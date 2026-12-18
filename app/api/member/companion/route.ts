import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireSession } from '@/lib/auth-session';

async function resolveMemberScope(
  request: Request,
  requestedMemberId: unknown
): Promise<{ ok: true; memberId: string; tenantId: string | null } | { ok: false; response: Response }> {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth;

  const memberId =
    auth.session.role === 'member'
      ? isUuid(requestedMemberId)
        ? String(requestedMemberId)
        : auth.session.userId
      : isUuid(requestedMemberId)
        ? String(requestedMemberId)
        : null;

  if (!memberId) {
    return { ok: false, response: badRequest('member_id must be a valid UUID.') };
  }

  if (auth.session.role === 'member' && memberId !== auth.session.userId) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Forbidden: cannot access another member account.' },
        { status: 403 }
      ),
    };
  }

  if (auth.session.role !== 'super_admin' && auth.session.role !== 'member') {
    const { data: row } = await supabaseAdmin
      .from('members')
      .select('tenant_id')
      .eq('id', memberId)
      .maybeSingle();
    if (!row || row.tenant_id !== auth.session.tenantId) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'Forbidden: member does not belong to your gym.' },
          { status: 403 }
        ),
      };
    }
  }

  return { ok: true, memberId, tenantId: auth.session.tenantId };
}

/**
 * GET /api/member/companion?member_id=...
 * Returns companion bundle + profile avatar_url + optional staff-dual-role check.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const access = await resolveMemberScope(request, url.searchParams.get('member_id'));
  if (!access.ok) return access.response;

  const [bundleRes, profileRes] = await Promise.all([
    supabaseAdmin.rpc('fn_member_companion_data', {
      p_member_id: access.memberId,
    }),
    supabaseAdmin
      .from('profiles')
      .select('avatar_url')
      .eq('user_id', access.memberId)
      .maybeSingle(),
  ]);

  if (bundleRes.error) {
    return databaseError(bundleRes.error, 'Could not load companion dashboard.');
  }

  let isStaffToo = false;
  const payload = (bundleRes.data ?? {}) as Record<string, unknown>;
  const memberObj = (payload.member ?? {}) as Record<string, unknown>;
  const phone10 = String(memberObj.phone ?? '').replace(/\D/g, '').slice(-10);
  const tenantId =
    typeof payload.tenant_id === 'string' && isUuid(payload.tenant_id)
      ? payload.tenant_id
      : access.tenantId;

  if (phone10.length === 10 && isUuid(tenantId)) {
    const { data: staffRows } = await supabaseAdmin
      .from('gym_users')
      .select('id, phone')
      .eq('tenant_id', tenantId);
    isStaffToo = (staffRows ?? []).some(
      (r: { phone?: string | null }) => String(r.phone ?? '').replace(/\D/g, '').slice(-10) === phone10
    );
  }

  return NextResponse.json({
    ok: true,
    data: bundleRes.data ?? {},
    avatar_url: profileRes.data?.avatar_url ?? null,
    is_staff_too: isStaffToo,
  });
}

/**
 * POST /api/member/companion
 * Actions: log_weight | log_workout | set_username | reserve_product | cancel_reservation | set_avatar
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const access = await resolveMemberScope(request, body.member_id ?? body.memberId);
  if (!access.ok) return access.response;

  const action = String(body.action ?? '').trim();

  if (action === 'log_weight') {
    const weightKg = Number(body.weight_kg ?? body.weightKg);
    if (!Number.isFinite(weightKg)) return badRequest('Enter your weight in kilograms.');
    const { error } = await supabaseAdmin.rpc('fn_member_log_weight', {
      p_member_id: access.memberId,
      p_weight_kg: weightKg,
    });
    if (error) return databaseError(error, 'Could not log weight.');
    return NextResponse.json({ ok: true });
  }

  if (action === 'log_workout') {
    const exercise = String(body.exercise ?? '').trim();
    const sets = Number(body.sets ?? 1);
    const reps = Number(body.reps);
    const weightUsed = Number(body.weight_used ?? body.weightUsed ?? 0);
    const split = String(body.split ?? 'Full Body');
    if (!exercise) return badRequest('Name the exercise first.');
    if (!Number.isFinite(reps) || reps < 1) return badRequest('Enter how many reps you did.');

    const { error } = await supabaseAdmin.rpc('fn_member_log_workout', {
      p_member_id: access.memberId,
      p_split: split,
      p_exercise: exercise,
      p_sets: sets,
      p_reps: reps,
      p_weight_used: weightUsed,
    });
    if (error) return databaseError(error, 'Could not log workout.');
    return NextResponse.json({ ok: true });
  }

  if (action === 'set_username') {
    const clean = String(body.username ?? '').trim().replace(/^@+/, '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9._]{2,23}$/.test(clean)) {
      return badRequest('Pick a handle of 3 to 24 characters: letters, numbers, dot or underscore.');
    }
    const { data, error } = await supabaseAdmin.rpc('fn_member_set_username', {
      p_member_id: access.memberId,
      p_username: clean,
    });
    if (error) return databaseError(error, 'Could not update handle.');
    const row = (data ?? {}) as Record<string, unknown>;
    return NextResponse.json({
      ok: true,
      username: typeof row.username === 'string' && row.username ? row.username : clean,
    });
  }

  if (action === 'reserve_product') {
    const productId = body.product_id ?? body.productId;
    const quantity = Number(body.quantity ?? 1);
    if (!isUuid(productId)) return badRequest('product_id must be a valid UUID.');
    const { data, error } = await supabaseAdmin.rpc('fn_member_reserve_product', {
      p_member_id: access.memberId,
      p_product_id: productId,
      p_quantity: Number.isInteger(quantity) && quantity > 0 ? quantity : 1,
    });
    if (error) return databaseError(error, 'Could not reserve product.');
    const row = (data ?? {}) as Record<string, unknown>;
    return NextResponse.json({ ok: true, merged: Boolean(row.merged) });
  }

  if (action === 'cancel_reservation') {
    const reservationId = body.reservation_id ?? body.reservationId;
    if (!isUuid(reservationId)) return badRequest('reservation_id must be a valid UUID.');
    const { error } = await supabaseAdmin.rpc('fn_member_cancel_reservation', {
      p_member_id: access.memberId,
      p_reservation_id: reservationId,
    });
    if (error) return databaseError(error, 'Could not cancel reservation.');
    return NextResponse.json({ ok: true });
  }

  if (action === 'set_avatar') {
    const rawUrl = body.avatar_url ?? body.avatarUrl ?? null;
    const avatarUrl = rawUrl === null ? null : String(rawUrl).trim();
    if (avatarUrl !== null && !/^https:\/\/\S+$/i.test(avatarUrl)) {
      return badRequest('avatar_url must be a valid https URL or null.');
    }
    const { error } = await supabaseAdmin.rpc('fn_member_set_avatar', {
      p_member_id: access.memberId,
      p_avatar_url: avatarUrl,
    });
    if (error) return databaseError(error, 'Could not update avatar.');
    return NextResponse.json({ ok: true });
  }

  return badRequest(`Unsupported companion action: ${action}`);
}

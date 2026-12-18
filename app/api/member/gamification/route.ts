import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { assertTenantScope, requireSession } from '@/lib/auth-session';

function resolveTargetMemberId(
  session: { role: string; userId: string },
  requestedMemberId: unknown
): { ok: true; memberId: string } | { ok: false; response: Response } {
  if (session.role === 'member') {
    if (isUuid(requestedMemberId) && String(requestedMemberId) !== session.userId) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'Forbidden: cannot access another member stats.' },
          { status: 403 }
        ),
      };
    }
    return { ok: true, memberId: session.userId };
  }
  if (!isUuid(requestedMemberId)) {
    return { ok: false, response: badRequest('member_id must be a valid UUID.') };
  }
  return { ok: true, memberId: String(requestedMemberId) };
}

/**
 * GET /api/member/gamification?type=badges|streak|stats|leaderboard|challenges|challenge_board
 */
export async function GET(request: Request) {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const type = url.searchParams.get('type') ?? '';
  const requestedMemberId = url.searchParams.get('member_id') ?? url.searchParams.get('viewer_id');

  if (type === 'badges' || type === 'streak' || type === 'stats') {
    const resolved = resolveTargetMemberId(auth.session, requestedMemberId);
    if (!resolved.ok) return resolved.response;

    const fn =
      type === 'badges'
        ? 'fn_member_badges'
        : type === 'streak'
          ? 'fn_member_streak'
          : 'fn_member_stats';

    const { data, error } = await supabaseAdmin.rpc(fn, {
      p_member_id: resolved.memberId,
    });
    if (error) return databaseError(error, 'Could not load member gamification data.');
    return NextResponse.json({ ok: true, data: data ?? null });
  }

  if (type === 'leaderboard') {
    const scope = assertTenantScope(auth.session, url.searchParams.get('tenant_id'));
    if (!scope.ok) return scope.response;

    const mode = url.searchParams.get('mode') ?? 'checkins';
    const limitRaw = Number(url.searchParams.get('limit') ?? 10);
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 10;
    const viewerId =
      auth.session.role === 'member'
        ? auth.session.userId
        : isUuid(requestedMemberId)
          ? requestedMemberId
          : null;

    const { data, error } = await supabaseAdmin.rpc('fn_monthly_leaderboard', {
      p_tenant_id: scope.tenantId,
      p_mode: mode,
      p_limit: limit,
      p_viewer_id: viewerId,
    });
    if (error) return databaseError(error, 'Could not load leaderboard.');
    return NextResponse.json({ ok: true, rows: Array.isArray(data) ? data : [] });
  }

  if (type === 'challenges') {
    const scope = assertTenantScope(auth.session, url.searchParams.get('tenant_id'));
    if (!scope.ok) return scope.response;

    const memberId =
      auth.session.role === 'member'
        ? auth.session.userId
        : isUuid(requestedMemberId)
          ? requestedMemberId
          : null;

    const { data, error } = await supabaseAdmin.rpc('fn_challenge_list', {
      p_tenant_id: scope.tenantId,
      p_member_id: memberId,
    });
    if (error) return databaseError(error, 'Could not load challenges.');
    return NextResponse.json({ ok: true, challenges: Array.isArray(data) ? data : [] });
  }

  if (type === 'challenge_board') {
    const challengeId = url.searchParams.get('challenge_id');
    if (!isUuid(challengeId)) return badRequest('challenge_id must be a valid UUID.');

    if (auth.session.role !== 'super_admin') {
      const { data: chRow } = await supabaseAdmin
        .from('gym_challenges')
        .select('tenant_id')
        .eq('id', challengeId)
        .maybeSingle();
      if (!chRow || chRow.tenant_id !== auth.session.tenantId) {
        return NextResponse.json(
          { ok: false, error: 'Forbidden: challenge belongs to another gym.' },
          { status: 403 }
        );
      }
    }

    const { data, error } = await supabaseAdmin.rpc('fn_challenge_board', {
      p_challenge_id: challengeId,
    });
    if (error) return databaseError(error, 'Could not load challenge board.');
    const row = (data ?? {}) as Record<string, unknown>;
    return NextResponse.json({ ok: true, board: Array.isArray(row.board) ? row.board : [] });
  }

  return badRequest(`Unsupported gamification query type: ${type}`);
}

export async function POST(request: Request) {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  if (body.action === 'join_challenge') {
    const challengeId = body.challenge_id ?? body.challengeId;
    if (!isUuid(challengeId)) return badRequest('challenge_id must be a valid UUID.');

    const resolved = resolveTargetMemberId(auth.session, body.member_id ?? body.memberId);
    if (!resolved.ok) return resolved.response;

    const { data, error } = await supabaseAdmin.rpc('fn_challenge_join', {
      p_challenge_id: challengeId,
      p_member_id: resolved.memberId,
    });
    if (error) return databaseError(error, 'Could not join challenge.');
    const row = (data ?? {}) as Record<string, unknown>;
    return NextResponse.json({ ok: true, alreadyJoined: Boolean(row.already_joined) });
  }

  return badRequest('Unsupported action.');
}

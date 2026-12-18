import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireSession } from '@/lib/auth-session';

/**
 * /api/member/account — the member's own identity and security settings.
 *
 *   GET  { member_id }                              -> security state + profile
 *   POST { member_id, action: 'password_setup' }    -> set password, mark it done
 *   POST { member_id, action: 'update_profile', … } -> edit profile fields
 *
 * WHY A ROUTE AND NOT A DIRECT SUPABASE CALL: the profile fields live on
 * `profiles`, but they go through fn_member_profile_update so the validation
 * rules live in ONE place rather than being reimplemented in the UI.
 *
 * PHASE 13 — the password half no longer touches Supabase Auth at all.
 * It used to call supabase.auth.updateUser(), which requires the user's OWN
 * access token. A desk-enrolled member has no auth.users row and therefore no
 * token, so that call could never succeed and the route answered with a
 * hardcoded 409 ("there is no password to set here") — a dead end that blocked
 * members on the setup screen. The credential is now a bcrypt hash written by
 * fn_member_set_password, so no auth session is needed at all.
 */

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 72; // bcrypt's hard limit: longer input is silently truncated.

interface PasswordCheck {
  ok: boolean;
  error?: string;
}

/**
 * Password policy, enforced here as well as in Supabase Auth. The client shows
 * the same rules, so a member is never told "too weak" only after submitting.
 */
function checkPassword(password: string, confirm: string): PasswordCheck {
  if (password.length < MIN_PASSWORD) {
    return { ok: false, error: `Use at least ${MIN_PASSWORD} characters.` };
  }
  if (password.length > MAX_PASSWORD) {
    return { ok: false, error: `Keep it under ${MAX_PASSWORD} characters.` };
  }
  if (password !== confirm) {
    return { ok: false, error: 'The two passwords do not match.' };
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return { ok: false, error: 'Include at least one letter and one number.' };
  }
  return { ok: true };
}

/** YYYY-MM-DD or null; '' and null both mean "not set". */
function parseDate(raw: unknown): { value: string | null } | null {
  if (raw === null || raw === undefined || raw === '') return { value: null };
  const text = String(raw);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  return { value: text };
}

async function authorizeMemberAccess(
  request: Request,
  requestedMemberId: unknown
): Promise<{ ok: true; memberId: string } | { ok: false; response: Response }> {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth;

  const targetId = isUuid(requestedMemberId)
    ? requestedMemberId
    : auth.session.role === 'member'
      ? auth.session.userId
      : null;

  if (!targetId) {
    return { ok: false, response: badRequest('member_id must be a valid UUID.') };
  }

  if (auth.session.role === 'member') {
    if (targetId !== auth.session.userId) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'Forbidden: cannot access another member account.' },
          { status: 403 }
        ),
      };
    }
    return { ok: true, memberId: targetId };
  }

  if (auth.session.role !== 'super_admin') {
    const { data: row } = await supabaseAdmin
      .from('members')
      .select('tenant_id')
      .eq('id', targetId)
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

  return { ok: true, memberId: targetId };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  try {
    const text = await request.text();
    if (text) body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return badRequest('Request body must be valid JSON.');
  }

  const access = await authorizeMemberAccess(
    request,
    url.searchParams.get('member_id') ?? body.member_id ?? body.memberId
  );
  if (!access.ok) return access.response;
  const memberId = access.memberId;

  const { data, error } = await supabaseAdmin.rpc('fn_member_security_state', {
    p_member_id: memberId,
  });
  if (error) return databaseError(error, 'Could not load your account state.');

  const state = (data ?? {}) as { password_setup_completed?: boolean; has_email?: boolean };

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('display_name, emergency_phone, gender, date_of_birth, username_changed_at')
    .eq('user_id', memberId)
    .maybeSingle();

  return NextResponse.json({
    ok: true,
    password_setup_completed: Boolean(state.password_setup_completed),
    has_email: Boolean(state.has_email),
    profile: profileError ? null : profile ?? null,
  });
}

export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const access = await authorizeMemberAccess(request, body.member_id ?? body.memberId);
  if (!access.ok) return access.response;
  const memberId = access.memberId;

  const action = String(body.action ?? 'update_profile');

  if (action === 'password_setup') {
    const password = String(body.password ?? '');
    const confirm = String(body.confirm ?? body.confirm_password ?? '');

    const check = checkPassword(password, confirm);
    if (!check.ok) return badRequest(check.error ?? 'That password will not work.');

    const currentPassword = body.current_password ?? body.currentPassword;

    const { data, error } = await supabaseAdmin.rpc('fn_member_set_password', {
      p_member_id: memberId,
      p_current_password: currentPassword == null ? null : String(currentPassword),
      p_new_password: password,
      p_confirm: confirm,
    });

    if (error) {
      return databaseError(error, 'Could not save that password.', 409);
    }

    const result = (data ?? {}) as { password_setup_completed?: boolean };

    return NextResponse.json({
      ok: true,
      password_setup_completed: result.password_setup_completed !== false,
    });
  }

  if (action === 'change_username') {
    if (!String(body.username ?? body.handle ?? '').trim()) {
      return badRequest('Type the handle you want first.');
    }

    const { data, error } = await supabaseAdmin.rpc('fn_member_set_username', {
      p_member_id: memberId,
      p_username: String(body.username ?? body.handle ?? ''),
    });
    if (error) return databaseError(error, 'Could not change your @handle.');

    const result = (data ?? {}) as {
      username?: string;
      changed?: boolean;
      next_change_available?: string;
    };

    return NextResponse.json({
      ok: true,
      username: result.username ?? null,
      changed: result.changed ?? false,
      next_change_available: result.next_change_available ?? null,
    });
  }

  if (action === 'update_profile') {
    const dob = parseDate(body.date_of_birth ?? body.dateOfBirth);
    if (!dob) return badRequest('Date of birth must be a real date (YYYY-MM-DD).');

    const { data, error } = await supabaseAdmin.rpc('fn_member_profile_update', {
      p_member_id: memberId,
      p_display_name: body.display_name ?? body.displayName ?? null,
      p_emergency_phone: body.emergency_phone ?? body.emergencyPhone ?? null,
      p_gender: body.gender ?? null,
      p_date_of_birth: dob.value,
    });
    if (error) return databaseError(error, 'Could not save your profile.');

    return NextResponse.json({ ok: true, profile: data });
  }

  return badRequest(
    "action must be 'change_username', 'password_setup' or 'update_profile'."
  );
}
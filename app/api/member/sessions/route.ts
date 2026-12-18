import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { requireSession } from '@/lib/auth-session';
import { badRequest, databaseError } from '@/lib/sqlstate';

/**
 * GET /api/member/sessions — paired entry/exit floor sessions via fn_member_sessions.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const requestedMemberId = url.searchParams.get('member_id');
  const memberId =
    auth.session.role === 'member'
      ? auth.session.userId
      : isUuid(requestedMemberId)
        ? requestedMemberId
        : null;

  if (!memberId) return badRequest('member_id must be a valid UUID.');

  if (auth.session.role === 'member' && isUuid(requestedMemberId) && requestedMemberId !== auth.session.userId) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cannot read another member sessions.' },
      { status: 403 }
    );
  }

  const limitRaw = Number(url.searchParams.get('limit') ?? 8);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 50) : 8;

  const { data, error } = await supabaseAdmin.rpc('fn_member_sessions', {
    p_member_id: memberId,
    p_limit: limit,
  });

  if (error) return databaseError(error, 'Could not load member sessions.');
  return NextResponse.json({ ok: true, sessions: Array.isArray(data) ? data : [] });
}

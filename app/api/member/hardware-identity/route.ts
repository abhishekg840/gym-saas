import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { requireSession } from '@/lib/auth-session';
import { badRequest, databaseError } from '@/lib/sqlstate';

/**
 * GET /api/member/hardware-identity — member's masked RFID/slot identity via fn_member_hardware_identity.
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
      { ok: false, error: 'Forbidden: cannot read another member hardware identity.' },
      { status: 403 }
    );
  }

  const { data, error } = await supabaseAdmin.rpc('fn_member_hardware_identity', {
    p_member_id: memberId,
  });

  if (error) return databaseError(error, 'Could not load hardware identity.');
  return NextResponse.json({ ok: true, identity: data ?? {} });
}

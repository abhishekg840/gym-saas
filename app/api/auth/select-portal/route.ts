import { NextResponse } from 'next/server';
import { attachSessionCookie, verifyPortalToken } from '@/lib/auth-session';
import { badRequest, readJsonBody } from '@/lib/sqlstate';

/**
 * POST /api/auth/select-portal
 *
 * Exchanges a short-lived signed `portal_token` (from /api/auth/login when an
 * account holds both owner and member identities) for the verified
 * `vyroniq_session` HttpOnly cookie.
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;

  const token = String(parsed.body.portal_token ?? '');
  const choice = String(parsed.body.choice ?? '');
  if (choice !== 'owner' && choice !== 'member') {
    return badRequest("choice must be 'owner' or 'member'.");
  }

  const portals = await verifyPortalToken(token);
  if (!portals) {
    return NextResponse.json(
      { ok: false, error: 'Portal selection expired. Please sign in again.' },
      { status: 401 }
    );
  }

  const claims = choice === 'owner' ? portals.owner : portals.member;
  const res = NextResponse.json({ ok: true });
  return attachSessionCookie(res, claims);
}

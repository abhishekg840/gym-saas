import { NextResponse } from 'next/server';
import { getMemberProStatus, resolveMemberContext } from '@/lib/member-pro';

/**
 * GET /api/member/pro/status
 * Returns whether Vyroniq Pro Member (₹49/month) is active for the current member.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ctx = await resolveMemberContext(
    request,
    url.searchParams.get('tenant_id'),
    url.searchParams.get('member_id')
  );
  if (!ctx.ok) return ctx.response;

  const pro = await getMemberProStatus(ctx.tenantId, ctx.memberId);
  return NextResponse.json({ ok: true, ...pro });
}

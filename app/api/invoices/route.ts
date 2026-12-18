import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { assertTenantScope, requireSession } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

/**
 * GET /api/invoices — list invoices scoped to the verified caller.
 * - Members can only read their own invoices (session.userId).
 * - Owners/receptionists can read invoices in their verified tenantId (with optional ?member_id=).
 */
export async function GET(request: Request) {
  const auth = await requireSession(request, ['owner', 'receptionist', 'member', 'super_admin']);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get('limit') ?? 200);
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 200;

  if (auth.session.role === 'member') {
    let q = supabaseAdmin
      .from('invoices')
      .select('id, amount, payment_method, status, issued_at, invoice_number')
      .eq('member_id', auth.session.userId)
      .order('issued_at', { ascending: false })
      .limit(limit);
    if (isUuid(auth.session.tenantId)) {
      q = q.eq('tenant_id', auth.session.tenantId);
    }
    const { data, error } = await q;
    if (error) return databaseError(error, 'Could not load your receipts.');
    return NextResponse.json({ ok: true, invoices: data ?? [] });
  }

  const scope = assertTenantScope(auth.session, url.searchParams.get('tenant_id'));
  if (!scope.ok) return scope.response;

  let q = supabaseAdmin
    .from('invoices')
    .select('*')
    .eq('tenant_id', scope.tenantId)
    .order('issued_at', { ascending: false })
    .limit(limit);

  const memberId = url.searchParams.get('member_id');
  if (memberId && isUuid(memberId)) {
    q = q.eq('member_id', memberId);
  }

  const { data, error } = await q;
  if (error) return databaseError(error, 'Could not load invoices.');
  return NextResponse.json({ ok: true, invoices: data ?? [] });
}

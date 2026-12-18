import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

/**
 * GET /api/admin/billing/status — owner/staff read of platform subscription status.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc('fn_platform_billing_status', {
    p_tenant_id: auth.tenantId,
  });

  if (error) return databaseError(error, 'Could not load subscription billing status.');
  return NextResponse.json({ ok: true, billing: data ?? {} });
}

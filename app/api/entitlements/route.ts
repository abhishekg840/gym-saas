import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

/**
 * GET /api/entitlements — server-verified tenant entitlements & subscription lock state.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(
    request,
    [url.searchParams.get('tenant_id')],
    ['owner', 'receptionist', 'member', 'super_admin']
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc('fn_resolve_entitlements', {
    p_tenant_id: auth.tenantId,
  });

  if (error) return databaseError(error, 'Could not resolve entitlements.');
  return NextResponse.json({ ok: true, grants: data ?? {} });
}

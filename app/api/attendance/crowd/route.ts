import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

/**
 * GET /api/attendance/crowd — server-verified live inside occupancy via fn_gym_live_crowd.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin.rpc('fn_gym_live_crowd', {
    p_tenant_id: auth.tenantId,
  });

  if (error) return databaseError(error, 'Could not load live occupancy.');
  return NextResponse.json({ ok: true, crowd: data ?? {} });
}

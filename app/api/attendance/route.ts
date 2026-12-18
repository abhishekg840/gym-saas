import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant, STAFF_ROLES } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

const ATTENDANCE_SELECT =
  'id, punch_time, method, status, member_id, members(full_name, phone, biometric_id)';

/**
 * GET /api/attendance — live attendance feed (staff) or rush count (?view=rush, member+staff).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const view = url.searchParams.get('view');

  if (view === 'rush') {
    const auth = await authorizeTenant(
      request,
      [url.searchParams.get('tenant_id')],
      ['member', 'owner', 'receptionist', 'super_admin']
    );
    if (!auth.ok) return auth.response;

    const since = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    const { count, error } = await supabaseAdmin
      .from('attendances')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', auth.tenantId)
      .eq('status', 'granted')
      .gte('punch_time', since);

    if (error) return databaseError(error, 'Could not read live floor count.');
    return NextResponse.json({ ok: true, insideNow: typeof count === 'number' ? count : 0 });
  }

  const auth = await authorizeTenant(
    request,
    [url.searchParams.get('tenant_id')],
    STAFF_ROLES
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin
    .from('attendances')
    .select(ATTENDANCE_SELECT)
    .eq('tenant_id', auth.tenantId)
    .order('punch_time', { ascending: false })
    .limit(100);

  if (error) return databaseError(error, 'Could not load attendance log.');
  return NextResponse.json({ ok: true, rows: data ?? [] });
}

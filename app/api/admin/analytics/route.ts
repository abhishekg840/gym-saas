import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant } from '@/lib/auth-session';
import { databaseError } from '@/lib/sqlstate';

/**
 * GET /api/admin/analytics — tenant-scoped membership & daily attendance stats.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const today = new Date().toISOString().split('T')[0];

  const [membersRes, attendancesRes] = await Promise.all([
    supabaseAdmin
      .from('members')
      .select('membership_end, amount_paid')
      .eq('tenant_id', tenantId),
    supabaseAdmin
      .from('attendances')
      .select('punch_time, status')
      .eq('tenant_id', tenantId)
      .gte('punch_time', `${today}T00:00:00Z`),
  ]);

  if (membersRes.error) return databaseError(membersRes.error, 'Could not load analytics.');
  if (attendancesRes.error) return databaseError(attendancesRes.error, 'Could not load attendance metrics.');

  let rev = 0;
  let active = 0;
  let expired = 0;
  const now = new Date();

  for (const m of membersRes.data ?? []) {
    rev += Number(m.amount_paid) || 0;
    if (m.membership_end && new Date(m.membership_end) >= now) {
      active++;
    } else {
      expired++;
    }
  }

  const rush: Record<string, number> = {
    '6AM-9AM (Morning)': 0,
    '9AM-12PM (Noon)': 0,
    '4PM-7PM (Evening)': 0,
    '7PM-10PM (Night)': 0,
  };

  const attRows = attendancesRes.data ?? [];
  for (const a of attRows) {
    const ts = a.punch_time;
    if (!ts) continue;
    const hour = new Date(ts).getHours();
    if (hour >= 6 && hour < 9) rush['6AM-9AM (Morning)']++;
    else if (hour >= 9 && hour < 12) rush['9AM-12PM (Noon)']++;
    else if (hour >= 16 && hour < 19) rush['4PM-7PM (Evening)']++;
    else if (hour >= 19 && hour < 22) rush['7PM-10PM (Night)']++;
  }

  return NextResponse.json({
    ok: true,
    stats: {
      totalRevenue: rev,
      totalMembers: (membersRes.data ?? []).length,
      activeMembers: active,
      expiredMembers: expired,
      todayCheckins: attRows.length,
      hourlyRush: rush,
    },
  });
}

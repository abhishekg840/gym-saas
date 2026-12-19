import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { authorizeTenant } from '@/lib/auth-session';

function crowdLabel(inside: number): 'Quiet' | 'Moderate' | 'Busy' {
  if (inside < 15) return 'Quiet';
  if (inside < 40) return 'Moderate';
  return 'Busy';
}

/**
 * GET /api/attendance/crowd — server-verified live inside occupancy.
 * Accessible to authenticated members (count + label only) and staff (count + roster).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(
    request,
    [url.searchParams.get('tenant_id')],
    ['member', 'owner', 'receptionist', 'super_admin']
  );
  if (!auth.ok) return auth.response;

  const isMember = auth.session.role === 'member';

  const { data, error } = await supabaseAdmin.rpc('fn_gym_live_crowd', {
    p_tenant_id: auth.tenantId,
  });

  if (!error && data && typeof data === 'object') {
    const payload = data as {
      inside?: number;
      label?: 'Quiet' | 'Moderate' | 'Busy';
      members?: unknown[];
    };
    const inside = Number(payload.inside ?? 0);
    return NextResponse.json({
      ok: true,
      crowd: {
        inside,
        label: payload.label ?? crowdLabel(inside),
        members: isMember ? [] : (payload.members ?? []),
      },
    });
  }

  // Resilient fallback if RPC is unavailable: count latest granted 'in' punches in last 3 hours
  const cutoffIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const { data: rows, error: fallbackErr } = await supabaseAdmin
    .from('attendances')
    .select('member_id, direction, punch_time, scanned_at')
    .eq('tenant_id', auth.tenantId)
    .eq('status', 'granted')
    .not('member_id', 'is', null)
    .gte('scanned_at', cutoffIso)
    .order('scanned_at', { ascending: false })
    .limit(500);

  if (fallbackErr) {
    return NextResponse.json(
      { ok: false, error: 'Could not load live occupancy.' },
      { status: 500 }
    );
  }

  const seen = new Set<string>();
  let inside = 0;
  for (const row of rows ?? []) {
    if (!row.member_id || seen.has(row.member_id)) continue;
    seen.add(row.member_id);
    if (row.direction !== 'out') inside += 1;
  }

  return NextResponse.json({
    ok: true,
    crowd: {
      inside,
      label: crowdLabel(inside),
      members: [],
    },
  });
}

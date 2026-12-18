import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { getSessionFromRequest } from '@/lib/auth-session';
import { isUuid, type GymSession } from '@/lib/session';

/**
 * GET /api/auth/session
 *
 * Returns the server-verified session derived strictly from the HttpOnly
 * `vyroniq_session` cookie (never from `forgeos_tenant` or client storage),
 * hydrated with authoritative user and gym display metadata.
 *
 * Returns HTTP 200 `{ ok: false, authenticated: false, session: null }` when
 * signed out so unauthenticated mount probes do not spam browser consoles.
 */
export async function GET(request: Request) {
  const verified = await getSessionFromRequest(request);
  if (!verified) {
    return NextResponse.json({ ok: false, authenticated: false, session: null });
  }

  let name = verified.role === 'super_admin' ? 'Super Admin' : 'User';
  let phone = '';
  let username: string | null = null;
  let tenantId: string | null = verified.tenantId ?? null;
  let passwordMustChange = false;
  let tenantName: string | null = null;
  let tenantPhone: string | null = null;
  let tenantUpiId: string | null = null;

  try {
    if (verified.role === 'member' && isUuid(verified.userId)) {
      const { data: member } = await supabaseAdmin
        .from('members')
        .select('id, full_name, phone, username, tenant_id, password_setup_completed')
        .eq('id', verified.userId)
        .maybeSingle();

      if (member) {
        name = typeof member.full_name === 'string' && member.full_name ? member.full_name : 'Member';
        phone = typeof member.phone === 'string' ? member.phone : '';
        username = typeof member.username === 'string' ? member.username : null;
        if (isUuid(member.tenant_id)) tenantId = member.tenant_id;
        passwordMustChange = member.password_setup_completed === false;
      }
    } else if (verified.role !== 'super_admin' && isUuid(verified.userId)) {
      const { data: staff } = await supabaseAdmin
        .from('gym_users')
        .select('id, full_name, phone, tenant_id')
        .eq('id', verified.userId)
        .maybeSingle();

      if (staff) {
        name = typeof staff.full_name === 'string' && staff.full_name ? staff.full_name : 'Staff';
        phone = typeof staff.phone === 'string' ? staff.phone : '';
        if (isUuid(staff.tenant_id)) tenantId = staff.tenant_id;
      }
    }

    if (isUuid(tenantId)) {
      const { data: tenant } = await supabaseAdmin
        .from('tenants')
        .select('id, name, phone, upi_id')
        .eq('id', tenantId)
        .maybeSingle();

      if (tenant) {
        tenantName = typeof tenant.name === 'string' ? tenant.name : null;
        tenantPhone = typeof tenant.phone === 'string' ? tenant.phone : null;
        tenantUpiId = typeof tenant.upi_id === 'string' && tenant.upi_id.trim() ? tenant.upi_id.trim() : null;
      }
    }
  } catch {
    // Non-fatal hydration failure: core verified claims remain authoritative.
  }

  const session: GymSession & { tenantUpiId?: string | null } = {
    userId: verified.userId,
    role: verified.role,
    name,
    phone,
    tenantId,
    tenantName,
    tenantPhone,
    tenantUpiId,
    username,
    passwordMustChange,
    userIdForPassword: verified.userId,
  };

  return NextResponse.json({
    ok: true,
    authenticated: true,
    session,
  });
}

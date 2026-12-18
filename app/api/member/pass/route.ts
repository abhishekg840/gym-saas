import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid, normalizePhone10 } from '@/lib/session';
import { badRequest, databaseError } from '@/lib/sqlstate';
import { requireSession } from '@/lib/auth-session';

/**
 * POST /api/member/pass — the lightweight membership check behind the Gate Pass.
 *
 * Body: { member_id: string }  or  { phone: string }
 *
 * The lookup runs on the server and returns only the fields a member may see
 * about themselves — the portal previously queried members straight from the
 * browser, which exposed every gym to a phone-fragment scrape. A gym pass is a
 * credential, not a location check: membership validity, expiry and freeze state
 * are the only things that decide whether a QR code is shown, and the kiosk
 * re-checks those same three things at scan time.
 */

interface PassMember {
  id: string;
  full_name: string;
  phone: string;
  username: string | null;
  tenant_id: string | null;
  tenant_name: string;
  upi_id: string | null;
  membership_end: string | null;
  status: string;
  is_frozen: boolean;
  freeze_end_date: string | null;
  total_freeze_days: number;
  amount_paid: number;
  days_left: number;
  is_expired: boolean;
}

const MEMBER_FIELDS =
  'id, full_name, phone, username, tenant_id, membership_end, status, is_frozen, freeze_end_date, total_freeze_days, amount_paid';

function daysLeft(membershipEnd: string | null): number {
  if (!membershipEnd) return 0;
  const target = new Date(membershipEnd);
  if (Number.isNaN(target.getTime())) return 0;
  return Math.ceil((target.getTime() - Date.now()) / 86_400_000);
}

export async function POST(request: Request) {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return badRequest('Request body must be valid JSON.');
  }

  const rawMemberId = body.member_id ?? body.memberId;
  const requestedMemberId = isUuid(rawMemberId) ? rawMemberId : null;
  const memberId =
    auth.session.role === 'member'
      ? requestedMemberId ?? auth.session.userId
      : requestedMemberId;

  if (auth.session.role === 'member' && memberId !== auth.session.userId) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cannot read another member pass.' },
      { status: 403 }
    );
  }

  const phone = memberId ? '' : normalizePhone10(String(body.phone ?? body.phone_number ?? ''));

  if (!memberId && phone.length !== 10) {
    return badRequest('Enter the full 10-digit mobile number on your membership.');
  }

  try {
    let query = memberId
      ? supabaseAdmin.from('members').select(MEMBER_FIELDS).eq('id', memberId)
      : supabaseAdmin
          .from('members')
          .select(MEMBER_FIELDS)
          .eq('phone', phone)
          .order('membership_end', { ascending: false });

    if (auth.session.role !== 'super_admin' && auth.session.tenantId) {
      query = query.eq('tenant_id', auth.session.tenantId);
    }

    const exact = await query.limit(5);

    if (exact.error) return databaseError(exact.error, 'Membership lookup failed.');
    let rows = exact.data ?? [];

    if (rows.length === 0 && !memberId) {
      let looseQuery = supabaseAdmin
        .from('members')
        .select(MEMBER_FIELDS)
        .like('phone', `%${phone}`)
        .order('membership_end', { ascending: false });

      if (auth.session.role !== 'super_admin' && auth.session.tenantId) {
        looseQuery = looseQuery.eq('tenant_id', auth.session.tenantId);
      }

      const loose = await looseQuery.limit(5);

      if (loose.error) return databaseError(loose.error, 'Membership lookup failed.');
      rows = loose.data ?? [];
    }

    if (rows.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error: 'No membership found for those details. Check them, or ask the front desk.',
        },
        { status: 404 }
      );
    }

    const row = rows[0] as unknown as Record<string, unknown>;
    if (auth.session.role === 'member' && String(row.id) !== auth.session.userId) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: cannot read another member pass.' },
        { status: 403 }
      );
    }
    const tenantId = typeof row.tenant_id === 'string' ? row.tenant_id : null;
    if (
      auth.session.role !== 'super_admin' &&
      auth.session.tenantId &&
      tenantId !== auth.session.tenantId
    ) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: cross-tenant access denied.' },
        { status: 403 }
      );
    }

    let tenantName = 'your gym';
    let tenantUpiId: string | null = null;

    if (tenantId) {
      const { data: tenant, error: tenantError } = await supabaseAdmin
        .from('tenants')
        .select('id, name, upi_id')
        .eq('id', tenantId)
        .maybeSingle();

      // A missing tenant row must not break the pass: the member still gets a
      // valid QR code, they just see a generic gym name.
      if (!tenantError && tenant) {
        const t = tenant as unknown as Record<string, unknown>;
        tenantName = (t.name as string) ?? tenantName;
        tenantUpiId = typeof t.upi_id === 'string' && t.upi_id.trim() ? t.upi_id.trim() : null;
      }
    }

    const membershipEnd = (row.membership_end as string | null) ?? null;
    const remaining = daysLeft(membershipEnd);

    const member: PassMember = {
      id: String(row.id),
      full_name: (row.full_name as string) ?? 'Member',
      phone: (row.phone as string) ?? phone,
      username: typeof row.username === 'string' ? row.username : null,
      tenant_id: tenantId,
      tenant_name: tenantName,
      upi_id: tenantUpiId,
      membership_end: membershipEnd,
      status: (row.status as string) ?? 'active',
      is_frozen: Boolean(row.is_frozen),
      freeze_end_date: (row.freeze_end_date as string | null) ?? null,
      total_freeze_days: Number(row.total_freeze_days) || 0,
      amount_paid: Number(row.amount_paid) || 0,
      days_left: remaining,
      is_expired: membershipEnd === null || remaining < 0,
    };

    return NextResponse.json({ ok: true, member, match_count: rows.length });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Member pass lookup failed';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

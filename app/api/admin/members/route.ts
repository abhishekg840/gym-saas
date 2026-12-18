import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { authorizeTenant } from '@/lib/auth-session';

function istDayStartIso(): string {
  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return `${todayStr}T00:00:00+05:30`;
}

/**
 * /api/admin/members — server-verified member roster, enrollment, and renewals.
 *
 *   GET   ?tenant_id=...&mode=options|full&include=plans,stats,tenant
 *   POST  { full_name, phone, email?, emergency_contact?, biometric_id?, plan_id?, amount_paid? }
 *   PATCH { member_id, action: 'renew' }
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(request, [url.searchParams.get('tenant_id')]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const mode = url.searchParams.get('mode') ?? 'full';
  const statusFilter = url.searchParams.get('status');
  const includeRaw = url.searchParams.get('include') ?? '';
  const includes = new Set(includeRaw.split(',').map((s) => s.trim()).filter(Boolean));

  if (mode === 'options') {
    let q = supabaseAdmin
      .from('members')
      .select('id, full_name, phone, status')
      .eq('tenant_id', tenantId)
      .order('full_name', { ascending: true })
      .limit(1000);
    if (statusFilter) {
      q = q.eq('status', statusFilter);
    }
    const { data, error } = await q;
    if (error) return databaseError(error, 'Could not load members.');
    return NextResponse.json({ ok: true, members: data ?? [] });
  }

  let membersQuery = supabaseAdmin
    .from('members')
    .select('*, plans(name)')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false });

  if (statusFilter) {
    membersQuery = membersQuery.eq('status', statusFilter);
  }

  const { data: members, error: mErr } = await membersQuery;
  if (mErr) return databaseError(mErr, 'Could not load members.');

  const result: Record<string, unknown> = {
    ok: true,
    members: members ?? [],
  };

  if (includes.has('plans')) {
    const { data: plans } = await supabaseAdmin
      .from('plans')
      .select('id, name, duration_days, price')
      .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
      .order('duration_days', { ascending: true });
    result.plans = plans ?? [];
  }

  if (includes.has('tenant')) {
    const { data: tenant } = await supabaseAdmin
      .from('tenants')
      .select('id, name, phone, upi_id, logo_url, subscription_status')
      .eq('id', tenantId)
      .maybeSingle();
    result.tenant = tenant ?? null;
  }

  if (includes.has('stats')) {
    const dayStart = istDayStartIso();
    const [invRes, punchRes] = await Promise.all([
      supabaseAdmin
        .from('invoices')
        .select('amount')
        .eq('tenant_id', tenantId)
        .gte('issued_at', dayStart),
      supabaseAdmin
        .from('attendances')
        .select('punch_time, direction, member_id')
        .eq('tenant_id', tenantId)
        .gte('punch_time', dayStart),
    ]);
    const invoiceRows = invRes.data ?? [];
    const todayRevenue = invoiceRows.reduce(
      (sum: number, row: { amount?: unknown }) => sum + (Number(row.amount) || 0),
      0
    );
    result.stats = {
      todayRevenue,
      paymentCount: invoiceRows.length,
      punches: punchRes.data ?? [],
    };
  }

  return NextResponse.json(result);
}

export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const auth = await authorizeTenant(request, [body.tenant_id, body.tenantId]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const fullName = String(body.full_name ?? '').trim();
  const phone = String(body.phone ?? '').trim();
  if (!fullName || !phone) {
    return badRequest('Full name and phone number are required.');
  }

  const emailRaw = body.email ? String(body.email).trim() : '';
  const emergencyRaw = body.emergency_contact ? String(body.emergency_contact).trim() : '';
  const bioParsed =
    body.biometric_id !== null && body.biometric_id !== undefined && String(body.biometric_id).trim() !== ''
      ? Number.parseInt(String(body.biometric_id), 10)
      : null;

  const planId = isUuid(body.plan_id) ? body.plan_id : null;
  let durationDays = 30;
  let defaultPrice = 0;

  if (planId) {
    const { data: planRow } = await supabaseAdmin
      .from('plans')
      .select('id, duration_days, price, tenant_id')
      .eq('id', planId)
      .maybeSingle();

    if (planRow) {
      if (planRow.tenant_id && planRow.tenant_id !== tenantId) {
        return NextResponse.json(
          { ok: false, error: 'Forbidden: plan belongs to another gym.' },
          { status: 403 }
        );
      }
      durationDays = Number(planRow.duration_days) || 30;
      defaultPrice = Number(planRow.price) || 0;
    }
  }

  const parsedAmount = Number(body.amount_paid);
  const feeAmount = Number.isFinite(parsedAmount) && parsedAmount >= 0 ? parsedAmount : defaultPrice;

  const now = new Date();
  const endDate = new Date(now);
  endDate.setDate(endDate.getDate() + durationDays);

  const { data: memberData, error: memberError } = await supabaseAdmin
    .from('members')
    .insert([
      {
        full_name: fullName,
        phone,
        email: emailRaw || null,
        emergency_contact: emergencyRaw || null,
        biometric_id: Number.isInteger(bioParsed) ? bioParsed : null,
        plan_id: planId,
        amount_paid: feeAmount,
        membership_start: now.toISOString().split('T')[0],
        membership_end: endDate.toISOString().split('T')[0],
        status: 'active',
        tenant_id: tenantId,
      },
    ])
    .select('*, plans(name)')
    .single();

  if (memberError || !memberData) {
    return databaseError(memberError, 'The member could not be enrolled.');
  }

  const invoicePayload = {
    tenant_id: tenantId,
    member_id: memberData.id,
    amount: feeAmount,
    payment_method: String(body.payment_method ?? 'Cash/UPI').trim() || 'Cash/UPI',
    status: 'paid',
  };

  const { data: invoiceData, error: invError } = await supabaseAdmin
    .from('invoices')
    .insert([invoicePayload])
    .select('id, amount, issued_at, status, payment_method')
    .maybeSingle();

  if (invError) {
    console.warn('[admin/members] initial invoice insert warning:', invError.message);
  }

  return NextResponse.json(
    { ok: true, member: memberData, invoice: invoiceData ?? null },
    { status: 201 }
  );
}

export async function PATCH(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const auth = await authorizeTenant(request, [body.tenant_id, body.tenantId]);
  if (!auth.ok) return auth.response;
  const tenantId = auth.tenantId;

  const memberId = body.member_id ?? body.memberId;
  if (!isUuid(memberId)) return badRequest('member_id must be a valid UUID.');

  const { data: existing, error: findErr } = await supabaseAdmin
    .from('members')
    .select('id, tenant_id, membership_end, amount_paid')
    .eq('id', memberId)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (findErr || !existing) {
    return NextResponse.json(
      { ok: false, error: 'Member not found in this gym.' },
      { status: 404 }
    );
  }

  const currentEnd = existing.membership_end ? new Date(existing.membership_end) : new Date();
  const today = new Date();
  const baseDate = !Number.isNaN(currentEnd.getTime()) && currentEnd > today ? currentEnd : today;
  const addDays = Number(body.duration_days) > 0 ? Number(body.duration_days) : 30;
  baseDate.setDate(baseDate.getDate() + addDays);
  const newEndStr = baseDate.toISOString().split('T')[0];

  const { error: updErr } = await supabaseAdmin
    .from('members')
    .update({ membership_end: newEndStr, status: 'active' })
    .eq('id', memberId)
    .eq('tenant_id', tenantId);

  if (updErr) return databaseError(updErr, 'Could not renew membership.');

  const renewalAmount = Number(body.amount) > 0 ? Number(body.amount) : Number(existing.amount_paid) || 1500;
  const { data: invoiceData } = await supabaseAdmin
    .from('invoices')
    .insert([
      {
        tenant_id: tenantId,
        member_id: memberId,
        amount: renewalAmount,
        payment_method: 'Renewal',
        status: 'paid',
      },
    ])
    .select('id, amount, issued_at, status, payment_method')
    .maybeSingle();

  return NextResponse.json({
    ok: true,
    membership_end: newEndStr,
    invoice: invoiceData ?? null,
  });
}

import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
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

function istTodayParts(): { month: number; day: number; year: number } {
  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [y, m, d] = todayStr.split('-').map(Number);
  return { year: y, month: m, day: d };
}

function generateTempPassword(length = 10): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const pick = (chars: string) => chars[crypto.randomInt(chars.length)];
  const chars = [pick(upper), pick(lower), pick(digits)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function computeAgeFromDob(dobStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dobStr)) return null;
  const [y, m, d] = dobStr.split('-').map(Number);
  const today = istTodayParts();
  let age = today.year - y;
  if (today.month < m || (today.month === m && today.day < d)) {
    age -= 1;
  }
  return age >= 5 && age <= 120 ? age : null;
}

interface BirthdayEntry {
  id: string;
  full_name: string;
  phone: string;
  date_of_birth: string;
  days_until: number;
  photo_url?: string | null;
}

function computeBirthdays(rows: Array<Record<string, unknown>>): {
  today: BirthdayEntry[];
  upcoming: BirthdayEntry[];
} {
  const { year, month, day } = istTodayParts();
  const todayMs = Date.UTC(year, month - 1, day);
  const todayList: BirthdayEntry[] = [];
  const upcomingList: BirthdayEntry[] = [];

  for (const r of rows) {
    const dob = typeof r.date_of_birth === 'string' ? r.date_of_birth.slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) continue;
    const [, m, d] = dob.split('-').map(Number);

    let nextBdayMs = Date.UTC(year, m - 1, d);
    if (nextBdayMs < todayMs) {
      nextBdayMs = Date.UTC(year + 1, m - 1, d);
    }
    const diffDays = Math.round((nextBdayMs - todayMs) / 86_400_000);
    if (diffDays < 0 || diffDays > 7) continue;

    const entry: BirthdayEntry = {
      id: String(r.id),
      full_name: String(r.full_name ?? 'Member'),
      phone: String(r.phone ?? ''),
      date_of_birth: dob,
      days_until: diffDays,
      photo_url: typeof r.photo_url === 'string' ? r.photo_url : null,
    };

    if (diffDays === 0) todayList.push(entry);
    else upcomingList.push(entry);
  }

  upcomingList.sort((a, b) => a.days_until - b.days_until);
  return { today: todayList, upcoming: upcomingList };
}

/**
 * /api/admin/members — server-verified member roster, enrollment, fee overrides,
 * password resets, and renewals.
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

  const memberRows = (members ?? []) as Array<Record<string, unknown>>;
  const birthdays = computeBirthdays(memberRows);

  const todayParts = istTodayParts();
  const todayUtc = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day);
  const expiringWindow = memberRows
    .filter((m) => {
      if (m.is_frozen) return false;
      const endStr = typeof m.membership_end === 'string' ? m.membership_end.slice(0, 10) : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(endStr)) return false;
      const [ey, em, ed] = endStr.split('-').map(Number);
      const diffDays = Math.round((Date.UTC(ey, em - 1, ed) - todayUtc) / 86_400_000);
      return diffDays >= -7 && diffDays <= 7;
    })
    .sort((a, b) => String(a.membership_end).localeCompare(String(b.membership_end)));

  const result: Record<string, unknown> = {
    ok: true,
    members: memberRows,
    birthdays,
    expiring_window: expiringWindow,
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

  // Tenant-scoped uniqueness pre-checks (same person can join multiple gyms,
  // but cannot duplicate phone/email inside the same tenant).
  const { data: dupPhone } = await supabaseAdmin
    .from('members')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .maybeSingle();
  if (dupPhone) {
    return NextResponse.json(
      { ok: false, error: 'A member with this phone number is already enrolled in your gym.' },
      { status: 409 }
    );
  }

  if (emailRaw) {
    const { data: dupEmail } = await supabaseAdmin
      .from('members')
      .select('id')
      .eq('tenant_id', tenantId)
      .ilike('email', emailRaw)
      .maybeSingle();
    if (dupEmail) {
      return NextResponse.json(
        { ok: false, error: 'A member with this email address is already enrolled in your gym.' },
        { status: 409 }
      );
    }
  }
  const emergencyRaw = body.emergency_contact ? String(body.emergency_contact).trim() : '';
  const bioParsed =
    body.biometric_id !== null && body.biometric_id !== undefined && String(body.biometric_id).trim() !== ''
      ? Number.parseInt(String(body.biometric_id), 10)
      : null;

  const dobRaw = body.date_of_birth ? String(body.date_of_birth).trim() : '';
  const dateOfBirth = /^\d{4}-\d{2}-\d{2}$/.test(dobRaw) ? dobRaw : null;

  const manualAgeRaw =
    body.age !== null && body.age !== undefined && String(body.age).trim() !== ''
      ? Number.parseInt(String(body.age), 10)
      : null;
  const age =
    dateOfBirth !== null
      ? computeAgeFromDob(dateOfBirth) ?? manualAgeRaw
      : manualAgeRaw !== null && manualAgeRaw >= 5 && manualAgeRaw <= 120
        ? manualAgeRaw
        : null;

  const genderRaw = body.gender ? String(body.gender).trim().toLowerCase() : '';
  const gender =
    genderRaw === 'male' || genderRaw === 'female' || genderRaw === 'other' ? genderRaw : null;

  const profession = body.profession ? String(body.profession).trim().slice(0, 80) : null;

  const photoUrlRaw = body.photo_url ? String(body.photo_url).trim() : '';
  const photoUrl = /^https:\/\/\S+$/i.test(photoUrlRaw) ? photoUrlRaw : null;

  const aadhaarRaw = body.aadhaar_photo_url ? String(body.aadhaar_photo_url).trim() : '';
  const aadhaarPath =
    aadhaarRaw && aadhaarRaw.startsWith(`tenant_${tenantId}/kyc/`) ? aadhaarRaw : null;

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

  const customDurationRaw =
    body.custom_duration_days !== null &&
    body.custom_duration_days !== undefined &&
    String(body.custom_duration_days).trim() !== ''
      ? Number.parseInt(String(body.custom_duration_days), 10)
      : body.duration_months !== null &&
          body.duration_months !== undefined &&
          String(body.duration_months).trim() !== ''
        ? Number.parseInt(String(body.duration_months), 10) * 30
        : null;

  if (customDurationRaw !== null && Number.isInteger(customDurationRaw) && customDurationRaw > 0) {
    durationDays = customDurationRaw;
  }

  const expiresAtRaw = typeof body.expires_at === 'string' ? body.expires_at.trim() : '';
  const manualExpiry = /^\d{4}-\d{2}-\d{2}$/.test(expiresAtRaw) ? expiresAtRaw : null;

  const customFeeRaw =
    body.custom_fee_amount !== null &&
    body.custom_fee_amount !== undefined &&
    String(body.custom_fee_amount).trim() !== ''
      ? Number(body.custom_fee_amount)
      : null;
  const customFeeAmount =
    customFeeRaw !== null && Number.isFinite(customFeeRaw) && customFeeRaw >= 0
      ? customFeeRaw
      : null;
  const customPlanLabel = body.custom_plan_label
    ? String(body.custom_plan_label).trim().slice(0, 80)
    : body.plan_name
      ? String(body.plan_name).trim().slice(0, 80)
      : null;

  const parsedAmount = Number(body.amount_paid);
  const feeAmount =
    Number.isFinite(parsedAmount) && parsedAmount >= 0
      ? parsedAmount
      : customFeeAmount ?? defaultPrice;

  const rawTempPass = typeof body.temp_password === 'string' ? body.temp_password.trim() : '';
  if (rawTempPass && (rawTempPass.length < 8 || rawTempPass.length > 72)) {
    return badRequest('Temporary password must be 8-72 characters.');
  }
  const tempPassword = rawTempPass || generateTempPassword(10);

  const now = new Date();
  const endDate = new Date(now);
  endDate.setDate(endDate.getDate() + durationDays);
  const membershipEnd = manualExpiry ?? endDate.toISOString().split('T')[0];

  const insertPayload: Record<string, unknown> = {
    full_name: fullName,
    phone,
    email: emailRaw || null,
    emergency_contact: emergencyRaw || null,
    biometric_id: Number.isInteger(bioParsed) ? bioParsed : null,
    plan_id: planId,
    amount_paid: feeAmount,
    membership_start: now.toISOString().split('T')[0],
    membership_end: membershipEnd,
    status: 'active',
    tenant_id: tenantId,
    date_of_birth: dateOfBirth,
    age,
    gender,
    profession: profession || null,
    photo_url: photoUrl,
    aadhaar_photo_url: aadhaarPath,
    custom_fee_amount: customFeeAmount,
    custom_plan_label: customPlanLabel || null,
    custom_duration_days: durationDays,
    password_setup_completed: false,
  };

  let { data: memberData, error: memberError } = await supabaseAdmin
    .from('members')
    .insert([insertPayload])
    .select('*, plans(name)')
    .single();

  // Graceful fallback if migration 0028 columns are not yet applied in DB
  if (memberError && /column .* does not exist/i.test(memberError.message ?? '')) {
    const legacyPayload = {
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
    };
    const retry = await supabaseAdmin
      .from('members')
      .insert([legacyPayload])
      .select('*, plans(name)')
      .single();
    memberData = retry.data;
    memberError = retry.error;
  }

  if (memberError || !memberData) {
    if (memberError?.code === '23505') {
      const msg = (memberError.message ?? '').toLowerCase();
      if (msg.includes('email')) {
        return NextResponse.json(
          { ok: false, error: 'A member with this email address is already enrolled in your gym.' },
          { status: 409 }
        );
      }
      if (msg.includes('phone')) {
        return NextResponse.json(
          { ok: false, error: 'A member with this phone number is already enrolled in your gym.' },
          { status: 409 }
        );
      }
    }
    return databaseError(memberError, 'The member could not be enrolled.');
  }

  // Provision hashed 8+ char temporary password in private.member_credentials
  const { error: passErr } = await supabaseAdmin.rpc('fn_member_set_temp_password', {
    p_tenant_id: tenantId,
    p_member_id: memberData.id,
    p_temp_password: tempPassword,
  });

  if (passErr) {
    console.warn('[admin/members] temp password RPC warning:', passErr.message);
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
    {
      ok: true,
      member: memberData,
      invoice: invoiceData ?? null,
      temp_password: passErr ? null : tempPassword,
    },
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

  const action = String(body.action ?? 'renew').trim().toLowerCase();

  const { data: existing, error: findErr } = await supabaseAdmin
    .from('members')
    .select('id, tenant_id, membership_end, amount_paid, custom_fee_amount')
    .eq('id', memberId)
    .eq('tenant_id', tenantId)
    .maybeSingle();

  if (findErr || !existing) {
    return NextResponse.json(
      { ok: false, error: 'Member not found in this gym.' },
      { status: 404 }
    );
  }

  // ---- Action: reset_password ----------------------------------------------
  if (action === 'reset_password') {
    const rawPass = typeof body.temp_password === 'string' ? body.temp_password.trim() : '';
    if (rawPass && (rawPass.length < 8 || rawPass.length > 72)) {
      return badRequest('Temporary password must be 8-72 characters.');
    }
    const tempPassword = rawPass || generateTempPassword(10);

    const { error: resetErr } = await supabaseAdmin.rpc('fn_member_set_temp_password', {
      p_tenant_id: tenantId,
      p_member_id: memberId,
      p_temp_password: tempPassword,
    });

    if (resetErr) {
      return databaseError(resetErr, 'Could not reset member password.');
    }

    return NextResponse.json({
      ok: true,
      member_id: memberId,
      temp_password: tempPassword,
      password_must_change: true,
    });
  }

  // ---- Action: update_fee --------------------------------------------------
  if (action === 'update_fee') {
    const feeVal =
      body.custom_fee_amount !== null &&
      body.custom_fee_amount !== undefined &&
      String(body.custom_fee_amount).trim() !== ''
        ? Number(body.custom_fee_amount)
        : null;
    if (feeVal !== null && (!Number.isFinite(feeVal) || feeVal < 0)) {
      return badRequest('custom_fee_amount must be zero or greater.');
    }

    const label =
      body.custom_plan_label !== undefined
        ? String(body.custom_plan_label ?? '').trim().slice(0, 80) || null
        : body.plan_name !== undefined
          ? String(body.plan_name ?? '').trim().slice(0, 80) || null
          : undefined;

    const customDaysRaw =
      body.custom_duration_days !== null &&
      body.custom_duration_days !== undefined &&
      String(body.custom_duration_days).trim() !== ''
        ? Number.parseInt(String(body.custom_duration_days), 10)
        : body.duration_months !== null &&
            body.duration_months !== undefined &&
            String(body.duration_months).trim() !== ''
          ? Number.parseInt(String(body.duration_months), 10) * 30
          : null;

    if (customDaysRaw !== null && (!Number.isInteger(customDaysRaw) || customDaysRaw <= 0)) {
      return badRequest('Duration must be greater than zero days.');
    }

    const expiresAtRaw = typeof body.expires_at === 'string' ? body.expires_at.trim() : '';
    let nextEndDate: string | undefined;
    if (/^\d{4}-\d{2}-\d{2}$/.test(expiresAtRaw)) {
      nextEndDate = expiresAtRaw;
    } else if (customDaysRaw !== null) {
      const calc = new Date();
      calc.setDate(calc.getDate() + customDaysRaw);
      nextEndDate = calc.toISOString().split('T')[0];
    }

    const patch: Record<string, unknown> = {
      custom_fee_amount: feeVal,
      ...(feeVal !== null ? { amount_paid: feeVal } : {}),
      ...(label !== undefined ? { custom_plan_label: label } : {}),
      ...(customDaysRaw !== null ? { custom_duration_days: customDaysRaw } : {}),
      ...(nextEndDate ? { membership_end: nextEndDate, status: 'active' } : {}),
    };

    const { data: updated, error: updErr } = await supabaseAdmin
      .from('members')
      .update(patch)
      .eq('id', memberId)
      .eq('tenant_id', tenantId)
      .select('*, plans(name)')
      .single();

    if (updErr) return databaseError(updErr, 'Could not update member fee.');
    return NextResponse.json({ ok: true, member: updated });
  }

  // ---- Action: update_profile ----------------------------------------------
  if (action === 'update_profile') {
    const patch: Record<string, unknown> = {};

    if (body.full_name !== undefined) {
      const fullName = String(body.full_name ?? '').trim();
      if (!fullName) return badRequest('full_name cannot be empty.');
      patch.full_name = fullName;
    }

    if (body.email !== undefined) {
      const email = body.email ? String(body.email).trim().toLowerCase() : null;
      if (email) {
        const { data: dupEmail } = await supabaseAdmin
          .from('members')
          .select('id')
          .eq('tenant_id', tenantId)
          .ilike('email', email)
          .neq('id', memberId)
          .maybeSingle();
        if (dupEmail) {
          return NextResponse.json(
            { ok: false, error: 'Another member in this gym already uses that email.' },
            { status: 409 }
          );
        }
      }
      patch.email = email;
    }

    if (body.emergency_phone !== undefined || body.emergency_contact !== undefined) {
      const rawEmg = body.emergency_phone !== undefined ? body.emergency_phone : body.emergency_contact;
      patch.emergency_contact = rawEmg ? String(rawEmg).trim() : null;
    }

    let nextDob: string | null | undefined = undefined;
    if (body.date_of_birth !== undefined) {
      const dobRaw = body.date_of_birth ? String(body.date_of_birth).trim() : '';
      if (dobRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dobRaw)) {
        return badRequest('date_of_birth must be in YYYY-MM-DD format.');
      }
      nextDob = dobRaw || null;
      patch.date_of_birth = nextDob;
    }

    if (body.age !== undefined || nextDob !== undefined) {
      const manualAgeRaw =
        body.age !== null && body.age !== undefined && String(body.age).trim() !== ''
          ? Number.parseInt(String(body.age), 10)
          : null;
      if (manualAgeRaw !== null && (!Number.isInteger(manualAgeRaw) || manualAgeRaw < 5 || manualAgeRaw > 120)) {
        return badRequest('age must be between 5 and 120.');
      }
      if (manualAgeRaw !== null) {
        patch.age = manualAgeRaw;
      } else if (nextDob) {
        const computed = computeAgeFromDob(nextDob);
        if (computed !== null) patch.age = computed;
      } else if (body.age !== undefined) {
        patch.age = null;
      }
    }

    if (body.gender !== undefined) {
      const gRaw = body.gender ? String(body.gender).trim().toLowerCase() : '';
      patch.gender = gRaw === 'male' || gRaw === 'female' || gRaw === 'other' ? gRaw : null;
    }

    if (body.profession !== undefined) {
      patch.profession = body.profession ? String(body.profession).trim().slice(0, 80) : null;
    }

    if (body.photo_url !== undefined) {
      const photoRaw = body.photo_url ? String(body.photo_url).trim() : '';
      if (photoRaw) {
        if (!/^https:\/\/\S+$/i.test(photoRaw) || !photoRaw.includes(`tenant_${tenantId}/members/`)) {
          return badRequest('photo_url must be a valid member photo in this gym.');
        }
        patch.photo_url = photoRaw;
      } else {
        patch.photo_url = null;
      }
    }

    if (body.aadhaar_photo_url !== undefined) {
      const aadhaarRaw = body.aadhaar_photo_url ? String(body.aadhaar_photo_url).trim() : '';
      if (aadhaarRaw) {
        if (!aadhaarRaw.startsWith(`tenant_${tenantId}/kyc/`)) {
          return badRequest('aadhaar_photo_url must belong to this gym KYC prefix.');
        }
        patch.aadhaar_photo_url = aadhaarRaw;
      } else {
        patch.aadhaar_photo_url = null;
      }
    }

    if (Object.keys(patch).length === 0) {
      return badRequest('No profile fields provided to update.');
    }

    const { data: updated, error: updErr } = await supabaseAdmin
      .from('members')
      .update(patch)
      .eq('id', memberId)
      .eq('tenant_id', tenantId)
      .select('*, plans(name)')
      .single();

    if (updErr) return databaseError(updErr, 'Could not update member profile.');
    return NextResponse.json({ ok: true, member: updated });
  }

  // ---- Action: renew (default) ---------------------------------------------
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

  const renewalAmount =
    Number(body.amount) > 0
      ? Number(body.amount)
      : Number(existing.custom_fee_amount ?? existing.amount_paid) || 1500;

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

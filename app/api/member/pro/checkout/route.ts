import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { MissingEnvError, requireEnv } from '@/lib/env';
import { databaseError, readJsonBody } from '@/lib/sqlstate';
import {
  MEMBER_PRO_PLAN_CODE,
  MEMBER_PRO_PRICE_INR,
  resolveMemberContext,
} from '@/lib/member-pro';

type CashfreeEnv = 'sandbox' | 'production';

function cashfreeBase(): { base: string; env: CashfreeEnv } {
  const raw = (process.env.CASHFREE_ENV ?? 'SANDBOX').trim().toUpperCase();
  if (raw === 'PRODUCTION') return { base: 'https://api.cashfree.com', env: 'production' };
  return { base: 'https://sandbox.cashfree.com', env: 'sandbox' };
}

function cashfreeCredentials(): { appId: string; secret: string } | null {
  try {
    return {
      appId: requireEnv('CASHFREE_APP_ID'),
      secret: requireEnv('CASHFREE_SECRET_KEY'),
    };
  } catch (err) {
    if (err instanceof MissingEnvError) return null;
    throw err;
  }
}

function phone10(raw: string | null | undefined): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

/**
 * POST /api/member/pro/checkout
 * Creates a ₹49/month Cashfree payment order for Vyroniq Pro Member.
 * Never activates the subscription client-side; activation happens via /api/member/pro/webhook.
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  const body = 'response' in parsed ? {} : parsed.body;

  const ctx = await resolveMemberContext(
    request,
    body.tenant_id ?? body.tenantId,
    body.member_id ?? body.memberId
  );
  if (!ctx.ok) return ctx.response;

  const { data: member, error: memberErr } = await supabaseAdmin
    .from('members')
    .select('id, full_name, phone, email')
    .eq('id', ctx.memberId)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle();

  if (memberErr) return databaseError(memberErr, 'Could not load member.');
  if (!member) {
    return NextResponse.json({ ok: false, error: 'Member not found.' }, { status: 404 });
  }

  const orderId = `mpro_${ctx.memberId.replace(/-/g, '').slice(0, 10)}_${Date.now().toString(36)}`;
  const creds = cashfreeCredentials();

  const { error: insertErr } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      plan_code: MEMBER_PRO_PLAN_CODE,
      amount_inr: MEMBER_PRO_PRICE_INR,
      status: 'pending',
      payment_provider: creds ? 'cashfree' : 'upi',
      provider_order_id: orderId,
    });

  if (insertErr) return databaseError(insertErr, 'Could not create Pro order.');

  if (!creds) {
    return NextResponse.json({
      ok: true,
      mode: 'pending_verification',
      order_id: orderId,
      amount_inr: MEMBER_PRO_PRICE_INR,
      plan_code: MEMBER_PRO_PLAN_CODE,
      message:
        'Order recorded as pending. Configure CASHFREE_APP_ID and CASHFREE_SECRET_KEY for instant UPI/card checkout.',
    });
  }

  const customerPhone = phone10(member.phone) || '9999999999';
  const customerEmail =
    (member.email as string | null)?.trim() ||
    `member+${ctx.memberId.slice(0, 8)}@vyroniq.app`;
  const origin = new URL(request.url).origin;
  const { base, env } = cashfreeBase();

  const cfResponse = await fetch(`${base}/pg/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-version': '2023-08-01',
      'x-client-id': creds.appId,
      'x-client-secret': creds.secret,
    },
    body: JSON.stringify({
      order_id: orderId,
      order_amount: MEMBER_PRO_PRICE_INR,
      order_currency: 'INR',
      customer_details: {
        customer_id: ctx.memberId,
        customer_name: member.full_name || 'Vyroniq Member',
        customer_email: customerEmail,
        customer_phone: customerPhone,
      },
      order_meta: {
        return_url: `${origin}/member/dashboard?pro_order=${orderId}`,
        notify_url: `${origin}/api/member/pro/webhook`,
      },
      order_note: 'Vyroniq Pro Member (₹49/month)',
      order_tags: {
        tenant_id: ctx.tenantId,
        member_id: ctx.memberId,
        plan_code: MEMBER_PRO_PLAN_CODE,
      },
    }),
  });

  const cfJson = (await cfResponse.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cfResponse.ok || !cfJson?.payment_session_id) {
    const message =
      (cfJson?.message as string) || `Cashfree refused the order (HTTP ${cfResponse.status}).`;
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    mode: 'cashfree',
    order_id: orderId,
    payment_session_id: String(cfJson.payment_session_id),
    amount_inr: MEMBER_PRO_PRICE_INR,
    currency: 'INR',
    cashfree_env: env,
  });
}

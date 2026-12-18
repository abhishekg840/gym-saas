import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { MissingEnvError, requireEnv } from '@/lib/env';
import { assertTenantScope, requireSession } from '@/lib/auth-session';

type CashfreeEnv = 'sandbox' | 'production';

const PLAN_PRICES: Record<string, { monthly: number; yearly: number; label: string }> = {
  starter: { monthly: 799, yearly: 7990, label: 'Starter' },
  pro: { monthly: 1499, yearly: 14990, label: 'Pro' },
};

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
 * POST /api/admin/billing/create-order — owner-scoped B2B Cashfree order creation.
 *
 * Requires an authenticated `owner` (or `super_admin`) session and strictly
 * enforces tenant isolation from the verified session.
 */
export async function POST(request: Request) {
  const auth = await requireSession(request, ['owner', 'super_admin']);
  if (!auth.ok) return auth.response;

  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const scope = assertTenantScope(auth.session, body.tenant_id ?? body.tenantId);
  if (!scope.ok) return scope.response;
  const tenantId = scope.tenantId;

  const planId = String(body.plan_id ?? body.planId ?? '').trim().toLowerCase();
  if (!(planId in PLAN_PRICES)) {
    return badRequest("plan_id must be 'starter' or 'pro'.");
  }

  const billingCycleRaw = String(body.billing_cycle ?? body.billingCycle ?? 'monthly').trim().toLowerCase();
  const billingCycle = billingCycleRaw === 'yearly' ? 'yearly' : 'monthly';
  const amount = PLAN_PRICES[planId][billingCycle];

  const { data: tenant, error: tenantError } = await supabaseAdmin
    .from('tenants')
    .select('id, name, owner_name, phone')
    .eq('id', tenantId)
    .maybeSingle();
  if (tenantError) return databaseError(tenantError, 'Could not load this gym for billing.');
  if (!tenant) return badRequest('Gym not found.', 404);

  const { data: ownerRow } = await supabaseAdmin
    .from('gym_users')
    .select('full_name, phone, email')
    .eq('tenant_id', tenantId)
    .eq('role', 'owner')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  const customerName =
    (ownerRow?.full_name as string) || (tenant.owner_name as string) || (tenant.name as string) || 'Gym Owner';
  const customerPhone = phone10((ownerRow?.phone as string) || (tenant.phone as string));
  const customerEmail =
    (ownerRow?.email as string)?.trim() || `billing+${String(tenantId).slice(0, 8)}@vyroniq.app`;

  if (!/^\d{10}$/.test(customerPhone)) {
    return badRequest('This gym has no valid owner phone number on file. Add one before subscribing.');
  }

  const creds = cashfreeCredentials();
  if (!creds) {
    return NextResponse.json(
      { ok: false, error: 'Cashfree is not configured. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY.' },
      { status: 503 }
    );
  }

  const orderId = `vyr_${String(tenantId).replace(/-/g, '').slice(0, 12)}_${Date.now().toString(36)}`;
  const origin = new URL(request.url).origin;
  const returnUrl = `${origin}/admin/billing/status?order_id={order_id}`;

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
      order_amount: amount,
      order_currency: 'INR',
      customer_details: {
        customer_id: String(tenantId),
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
      },
      order_meta: {
        return_url: returnUrl,
      },
      order_note: `Vyroniq ${PLAN_PRICES[planId].label} plan (${billingCycle})`,
      order_tags: {
        tenant_id: String(tenantId),
        plan_id: planId,
        billing_cycle: billingCycle,
      },
    }),
  });

  const cfJson = (await cfResponse.json().catch(() => null)) as Record<string, unknown> | null;
  if (!cfResponse.ok || !cfJson?.payment_session_id) {
    const message =
      (cfJson?.message as string) || `Cashfree refused the order (HTTP ${cfResponse.status}).`;
    console.error('[admin/billing/create-order] Cashfree error:', message);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }

  const { error: ledgerError } = await supabaseAdmin.rpc('fn_platform_record_order', {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    p_payment_session_id: String(cfJson.payment_session_id),
    p_plan_id: planId,
    p_billing_cycle: billingCycle,
    p_amount: amount,
  });
  if (ledgerError) {
    console.error('[admin/billing/create-order] ledger write failed:', ledgerError.message);
  }

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    payment_session_id: String(cfJson.payment_session_id),
    amount,
    currency: 'INR',
    plan_id: planId,
    billing_cycle: billingCycle,
    cashfree_env: env,
    ledger_recorded: !ledgerError,
  });
}

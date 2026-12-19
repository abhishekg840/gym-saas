import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { MissingEnvError, requireEnv } from '@/lib/env';

const PAYMENT_SUCCESS = 'PAYMENT_SUCCESS_WEBHOOK';

function cashfreeSecret(): string | null {
  try {
    return requireEnv('CASHFREE_SECRET_KEY');
  } catch (err) {
    if (err instanceof MissingEnvError) return null;
    throw err;
  }
}

function verifySignature(
  rawBody: string,
  timestamp: string,
  signature: string,
  secret: string
): boolean {
  if (!timestamp || !signature) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}${rawBody}`).digest('base64');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/member/pro/webhook
 * Verifies Cashfree HMAC-SHA256 webhook signature and activates member_pro_subscriptions for 30 days.
 */
export async function POST(request: Request) {
  const secret = cashfreeSecret();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: 'CASHFREE_SECRET_KEY is not configured.' },
      { status: 503 }
    );
  }

  const rawBody = await request.text();
  const timestamp = request.headers.get('x-webhook-timestamp') ?? '';
  const signature = request.headers.get('x-webhook-signature') ?? '';

  if (!verifySignature(rawBody, timestamp, signature, secret)) {
    return NextResponse.json({ ok: false, error: 'Invalid signature.' }, { status: 401 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Malformed JSON.' }, { status: 400 });
  }

  if (payload.type !== PAYMENT_SUCCESS) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const data = (payload.data ?? {}) as Record<string, unknown>;
  const order = (data.order ?? {}) as Record<string, unknown>;
  const orderId = typeof order.order_id === 'string' ? order.order_id : '';
  if (!orderId) {
    return NextResponse.json({ ok: true, ignored: true, reason: 'missing_order_id' });
  }

  const { data: subRow, error: lookupErr } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .select('id, tenant_id, member_id, status')
    .eq('provider_order_id', orderId)
    .maybeSingle();

  if (lookupErr) {
    return NextResponse.json({ ok: false, error: lookupErr.message }, { status: 500 });
  }
  if (!subRow) {
    return NextResponse.json({ ok: true, ignored: true, reason: 'unknown_order' });
  }
  if (subRow.status === 'active') {
    return NextResponse.json({ ok: true, already_active: true });
  }

  const now = new Date();
  const { data: existingActive } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .select('expires_at')
    .eq('tenant_id', subRow.tenant_id)
    .eq('member_id', subRow.member_id)
    .eq('status', 'active')
    .gt('expires_at', now.toISOString())
    .order('expires_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const startBase =
    existingActive?.expires_at && new Date(existingActive.expires_at) > now
      ? new Date(existingActive.expires_at)
      : now;
  const expiresAt = new Date(startBase.getTime() + 30 * 86_400_000);

  const { error: updErr } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .update({
      status: 'active',
      starts_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
    })
    .eq('id', subRow.id);

  if (updErr) {
    return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, activated: true, expires_at: expiresAt.toISOString() });
}

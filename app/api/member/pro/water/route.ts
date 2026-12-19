import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';

/**
 * GET /api/member/pro/water?date=YYYY-MM-DD
 * Returns daily water logs, total ml, and water_target_ml.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const ctx = await resolveMemberContext(
    request,
    url.searchParams.get('tenant_id'),
    url.searchParams.get('member_id')
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const dateParam = url.searchParams.get('date')?.trim() ?? '';
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
    ? dateParam
    : new Date().toISOString().slice(0, 10);

  const [{ data: logs, error }, { data: profile }] = await Promise.all([
    supabaseAdmin
      .from('member_water_logs')
      .select('id, log_date, amount_ml, created_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('log_date', logDate)
      .order('created_at', { ascending: false }),
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('water_target_ml')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
  ]);

  if (error) return databaseError(error, 'Could not load water logs.');

  const totalMl = ((logs ?? []) as Array<{ amount_ml?: number }>).reduce(
    (sum, r) => sum + Number(r.amount_ml || 0),
    0
  );

  return NextResponse.json({
    ok: true,
    log_date: logDate,
    total_ml: totalMl,
    target_ml: Number(profile?.water_target_ml ?? 3000),
    logs: logs ?? [],
  });
}

/**
 * POST /api/member/pro/water
 * Logs water intake (e.g. 250 ml, 500 ml).
 */
export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const ctx = await resolveMemberContext(
    request,
    body.tenant_id ?? body.tenantId,
    body.member_id ?? body.memberId
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const amountMl = Number.parseInt(String(body.amount_ml ?? '250'), 10);
  if (!Number.isInteger(amountMl) || amountMl <= 0 || amountMl > 5000) {
    return badRequest('amount_ml must be between 1 and 5000.');
  }

  const dateRaw = typeof body.log_date === 'string' ? body.log_date.trim() : '';
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
    ? dateRaw
    : new Date().toISOString().slice(0, 10);

  const { data: inserted, error } = await supabaseAdmin
    .from('member_water_logs')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      log_date: logDate,
      amount_ml: amountMl,
    })
    .select('id, log_date, amount_ml, created_at')
    .single();

  if (error) return databaseError(error, 'Could not log water intake.');
  return NextResponse.json({ ok: true, log: inserted });
}

/**
 * DELETE /api/member/pro/water?id=<uuid>
 */
export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const ctx = await resolveMemberContext(
    request,
    url.searchParams.get('tenant_id'),
    url.searchParams.get('member_id')
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return badRequest('id must be a valid UUID.');

  const { error } = await supabaseAdmin
    .from('member_water_logs')
    .delete()
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId);

  if (error) return databaseError(error, 'Could not delete water log.');
  return NextResponse.json({ ok: true });
}

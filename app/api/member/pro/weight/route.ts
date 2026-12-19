import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';
import { updateWeightEMA } from '@/lib/fitness-math';

/**
 * GET /api/member/pro/weight
 * Returns recent bodyweight logs with 7-day EMA trend.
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

  const { data: logs, error } = await supabaseAdmin
    .from('member_weight_logs')
    .select('id, log_date, weight_kg, ema_7d, created_at')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .order('log_date', { ascending: false })
    .limit(30);

  if (error) return databaseError(error, 'Could not load weight logs.');
  return NextResponse.json({ ok: true, logs: logs ?? [] });
}

/**
 * POST /api/member/pro/weight
 * Upserts daily bodyweight and updates 7-day EMA via updateWeightEMA.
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

  const weightKg = Number(body.weight_kg);
  if (!Number.isFinite(weightKg) || weightKg <= 20 || weightKg >= 350) {
    return badRequest('weight_kg must be between 20 and 350.');
  }

  const dateRaw = typeof body.log_date === 'string' ? body.log_date.trim() : '';
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
    ? dateRaw
    : new Date().toISOString().slice(0, 10);

  const { data: prevRow } = await supabaseAdmin
    .from('member_weight_logs')
    .select('ema_7d, weight_kg')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .lt('log_date', logDate)
    .order('log_date', { ascending: false })
    .limit(1)
    .maybeSingle();

  const ema7d = updateWeightEMA(
    prevRow?.ema_7d ? Number(prevRow.ema_7d) : prevRow?.weight_kg ? Number(prevRow.weight_kg) : null,
    weightKg
  );

  const { data: saved, error } = await supabaseAdmin
    .from('member_weight_logs')
    .upsert(
      {
        tenant_id: ctx.tenantId,
        member_id: ctx.memberId,
        log_date: logDate,
        weight_kg: weightKg,
        ema_7d: ema7d,
      },
      { onConflict: 'member_id,log_date' }
    )
    .select('id, log_date, weight_kg, ema_7d, created_at')
    .single();

  if (error) return databaseError(error, 'Could not log bodyweight.');

  await supabaseAdmin
    .from('member_fitness_profiles')
    .update({ weight_kg: weightKg, updated_at: new Date().toISOString() })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId);

  return NextResponse.json({ ok: true, log: saved });
}

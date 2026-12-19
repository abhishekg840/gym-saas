import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';

/**
 * GET /api/member/pro/workout/logs
 * Returns recent set logs and per-exercise progressive overload history.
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

  const exerciseFilter = url.searchParams.get('exercise_name')?.trim();

  let query = supabaseAdmin
    .from('member_workout_logs')
    .select('id, plan_id, exercise_name, set_number, reps, weight_kg, rest_seconds, logged_at')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .order('logged_at', { ascending: false })
    .limit(120);

  if (exerciseFilter) {
    query = query.eq('exercise_name', exerciseFilter);
  }

  const { data: logs, error } = await query;
  if (error) return databaseError(error, 'Could not load workout logs.');

  const summaryMap: Record<
    string,
    { last_weight_kg: number; last_reps: number; best_weight_kg: number; last_logged_at: string }
  > = {};

  for (const row of logs ?? []) {
    const key = row.exercise_name;
    const w = Number(row.weight_kg);
    const r = Number(row.reps);
    if (!summaryMap[key]) {
      summaryMap[key] = {
        last_weight_kg: w,
        last_reps: r,
        best_weight_kg: w,
        last_logged_at: row.logged_at,
      };
    } else if (w > summaryMap[key].best_weight_kg) {
      summaryMap[key].best_weight_kg = w;
    }
  }

  return NextResponse.json({
    ok: true,
    logs: logs ?? [],
    exercise_history: summaryMap,
  });
}

/**
 * POST /api/member/pro/workout/logs
 * Logs one set (exercise_name, set_number, reps, weight_kg, rest_seconds).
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

  const exerciseName = String(body.exercise_name ?? '').trim().slice(0, 120);
  if (!exerciseName) return badRequest('exercise_name is required.');

  const setNumber = Number.parseInt(String(body.set_number ?? '1'), 10);
  const reps = Number.parseInt(String(body.reps ?? '0'), 10);
  const weightKg = Number(body.weight_kg ?? 0);
  const restSeconds =
    body.rest_seconds !== undefined && body.rest_seconds !== null && String(body.rest_seconds).trim() !== ''
      ? Number.parseInt(String(body.rest_seconds), 10)
      : null;

  if (!Number.isInteger(setNumber) || setNumber <= 0) {
    return badRequest('set_number must be a positive integer.');
  }
  if (!Number.isInteger(reps) || reps <= 0) {
    return badRequest('reps must be a positive integer.');
  }
  if (!Number.isFinite(weightKg) || weightKg < 0) {
    return badRequest('weight_kg must be 0 or greater.');
  }

  const planId = isUuid(body.plan_id) ? body.plan_id : null;

  const { data: inserted, error } = await supabaseAdmin
    .from('member_workout_logs')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      plan_id: planId,
      exercise_name: exerciseName,
      set_number: setNumber,
      reps,
      weight_kg: weightKg,
      rest_seconds: restSeconds,
    })
    .select('id, plan_id, exercise_name, set_number, reps, weight_kg, rest_seconds, logged_at')
    .single();

  if (error) return databaseError(error, 'Could not log workout set.');
  return NextResponse.json({ ok: true, log: inserted });
}

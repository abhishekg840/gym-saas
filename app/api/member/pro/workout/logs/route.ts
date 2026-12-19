import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';
import {
  calculateEpley1RM,
  recommendDoubleProgression,
  type ProgressionRecommendation,
  type WorkingSetSample,
} from '@/lib/fitness-math';

interface WorkoutLogRow {
  id: string;
  plan_id: string | null;
  exercise_name: string;
  set_number: number;
  reps: number;
  weight_kg: number;
  rest_seconds: number | null;
  is_warmup?: boolean | null;
  rpe?: number | null;
  rir?: number | null;
  e1rm?: number | null;
  is_pr?: boolean | null;
  logged_at: string;
}

/**
 * GET /api/member/pro/workout/logs
 * Returns recent set logs, per-exercise working set history, e1RM, PRs, and double-progression cues.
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
    .select(
      'id, plan_id, exercise_name, set_number, reps, weight_kg, rest_seconds, is_warmup, rpe, rir, e1rm, is_pr, logged_at'
    )
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .order('logged_at', { ascending: false })
    .limit(200);

  if (exerciseFilter) {
    query = query.eq('exercise_name', exerciseFilter);
  }

  const [{ data: logs, error }, { data: catalogRows }, { data: activePlan }] = await Promise.all([
    query,
    supabaseAdmin
      .from('exercise_catalog')
      .select('name, default_increment_kg'),
    supabaseAdmin
      .from('member_workout_plans')
      .select('plan_json')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (error) return databaseError(error, 'Could not load workout logs.');

  const incrementByName = new Map<string, number>();
  for (const c of catalogRows ?? []) {
    incrementByName.set(String(c.name), Number(c.default_increment_kg || 2.5));
  }

  const planConfigByName = new Map<
    string,
    { repMin: number; repMax: number; targetSets?: number; incrementKg: number; targetRir: number }
  >();
  const planDays = (
    (activePlan?.plan_json as {
      days?: Array<{
        exercises?: Array<{
          name: string;
          rep_min?: number;
          rep_max?: number;
          target_sets?: number;
          sets?: number;
          default_increment_kg?: number;
          target_rir?: number;
        }>;
      }>;
    } | null)?.days ?? []
  );
  for (const d of planDays) {
    for (const ex of d.exercises ?? []) {
      planConfigByName.set(ex.name, {
        repMin: Number(ex.rep_min ?? 8),
        repMax: Number(ex.rep_max ?? 12),
        targetSets: Number(ex.target_sets ?? ex.sets ?? 3),
        incrementKg: Number(ex.default_increment_kg ?? incrementByName.get(ex.name) ?? 2.5),
        targetRir: Number(ex.target_rir ?? 1),
      });
    }
  }

  const workingRowsByExercise = new Map<string, WorkoutLogRow[]>();
  for (const raw of (logs ?? []) as WorkoutLogRow[]) {
    if (raw.is_warmup) continue;
    const list = workingRowsByExercise.get(raw.exercise_name) ?? [];
    list.push(raw);
    workingRowsByExercise.set(raw.exercise_name, list);
  }

  const summaryMap: Record<
    string,
    {
      last_weight_kg: number;
      last_reps: number;
      best_weight_kg: number;
      best_e1rm: number;
      best_volume: number;
      last_logged_at: string;
      last_working_sets: WorkingSetSample[];
      recommendation: ProgressionRecommendation;
    }
  > = {};

  for (const [exName, rows] of workingRowsByExercise.entries()) {
    const latestDate = rows[0].logged_at.slice(0, 10);
    const lastWorkingSets: WorkingSetSample[] = rows
      .filter((r) => r.logged_at.slice(0, 10) === latestDate)
      .map((r) => ({
        weight_kg: Number(r.weight_kg),
        reps: Number(r.reps),
        rir: r.rir ?? null,
      }));

    let bestWeight = 0;
    let bestE1rm = 0;
    let bestVol = 0;
    for (const r of rows) {
      const w = Number(r.weight_kg);
      const reps = Number(r.reps);
      const e1 = Number(r.e1rm ?? calculateEpley1RM(w, reps));
      if (w > bestWeight) bestWeight = w;
      if (e1 > bestE1rm) bestE1rm = e1;
      if (w * reps > bestVol) bestVol = w * reps;
    }

    const cfg = planConfigByName.get(exName);
    const inc = cfg?.incrementKg ?? incrementByName.get(exName) ?? 2.5;
    const recommendation = recommendDoubleProgression(
      lastWorkingSets,
      cfg?.repMin ?? 8,
      cfg?.repMax ?? 12,
      inc,
      cfg?.targetRir ?? 1,
      { targetSets: cfg?.targetSets }
    );

    summaryMap[exName] = {
      last_weight_kg: Number(rows[0].weight_kg),
      last_reps: Number(rows[0].reps),
      best_weight_kg: bestWeight,
      best_e1rm: bestE1rm,
      best_volume: Math.round(bestVol),
      last_logged_at: rows[0].logged_at,
      last_working_sets: lastWorkingSets,
      recommendation,
    };
  }

  return NextResponse.json({
    ok: true,
    logs: logs ?? [],
    exercise_history: summaryMap,
  });
}

/**
 * POST /api/member/pro/workout/logs
 * Logs one set (supports warmup toggle, RPE/RIR, Epley e1RM, and PR detection).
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
  const isWarmup = Boolean(body.is_warmup);
  const restSeconds =
    body.rest_seconds !== undefined && body.rest_seconds !== null && String(body.rest_seconds).trim() !== ''
      ? Number.parseInt(String(body.rest_seconds), 10)
      : null;

  const rirRaw =
    body.rir !== undefined && body.rir !== null && String(body.rir).trim() !== ''
      ? Number.parseInt(String(body.rir), 10)
      : null;
  const rpeRaw =
    body.rpe !== undefined && body.rpe !== null && String(body.rpe).trim() !== ''
      ? Number(body.rpe)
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

  const e1rm = isWarmup ? null : calculateEpley1RM(weightKg, reps);
  const setVolume = isWarmup ? 0 : weightKg * reps;

  let weightPr = false;
  let e1rmPr = false;
  let volumePr = false;

  if (!isWarmup && weightKg > 0) {
    const { data: prevRows } = await supabaseAdmin
      .from('member_workout_logs')
      .select('weight_kg, reps, e1rm')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('exercise_name', exerciseName)
      .eq('is_warmup', false)
      .limit(200);

    let maxW = 0;
    let maxE1 = 0;
    let maxVol = 0;
    for (const r of prevRows ?? []) {
      const w = Number(r.weight_kg || 0);
      const rp = Number(r.reps || 0);
      const e1 = Number(r.e1rm ?? calculateEpley1RM(w, rp));
      if (w > maxW) maxW = w;
      if (e1 > maxE1) maxE1 = e1;
      if (w * rp > maxVol) maxVol = w * rp;
    }

    if ((prevRows ?? []).length > 0) {
      weightPr = weightKg > maxW;
      e1rmPr = (e1rm ?? 0) > maxE1;
      volumePr = setVolume > maxVol;
    }
  }

  const isPr = !isWarmup && (weightPr || e1rmPr || volumePr);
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
      is_warmup: isWarmup,
      rpe: rpeRaw !== null && Number.isFinite(rpeRaw) ? rpeRaw : null,
      rir: rirRaw !== null && Number.isInteger(rirRaw) ? rirRaw : null,
      e1rm,
      is_pr: isPr,
    })
    .select(
      'id, plan_id, exercise_name, set_number, reps, weight_kg, rest_seconds, is_warmup, rpe, rir, e1rm, is_pr, logged_at'
    )
    .single();

  if (error) return databaseError(error, 'Could not log workout set.');

  return NextResponse.json({
    ok: true,
    log: inserted,
    prs: {
      weight_pr: weightPr,
      e1rm_pr: e1rmPr,
      volume_pr: volumePr,
    },
  });
}

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { databaseError } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';
import { calculateEpley1RM, calculateNutritionTargets, type ActivityLevel, type FitnessGoal, type Gender } from '@/lib/fitness-math';

interface WorkoutLogRow {
  exercise_name: string;
  weight_kg: number;
  reps: number;
  is_warmup?: boolean | null;
  e1rm?: number | null;
  is_pr?: boolean | null;
  logged_at: string;
}

interface NutritionLogRow {
  log_date: string;
  calories: number;
  protein_g?: number | null;
}

interface WeightLogRow {
  log_date: string;
  weight_kg: number;
  ema_7d: number | null;
}

/**
 * GET /api/member/pro/analytics
 * Weekly Fitness Report: strength progression, muscle-group volume, 7d EMA weight trend,
 * adherence %, 14-day calorie adaptation suggestion, and deload recovery flag.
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

  const now = new Date();
  const isoDaysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
  const dateDaysAgo = (d: number) => isoDaysAgo(d).slice(0, 10);

  const [
    { data: profile },
    { data: workoutLogs, error: wErr },
    { data: nutritionLogs, error: nErr },
    { data: weightLogs, error: wtErr },
    { data: catalogRows },
  ] = await Promise.all([
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
    supabaseAdmin
      .from('member_workout_logs')
      .select('exercise_name, weight_kg, reps, is_warmup, e1rm, is_pr, logged_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .gte('logged_at', isoDaysAgo(35))
      .order('logged_at', { ascending: true }),
    supabaseAdmin
      .from('member_nutrition_logs')
      .select('log_date, calories, protein_g')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .gte('log_date', dateDaysAgo(14))
      .order('log_date', { ascending: true }),
    supabaseAdmin
      .from('member_weight_logs')
      .select('log_date, weight_kg, ema_7d')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .gte('log_date', dateDaysAgo(28))
      .order('log_date', { ascending: true }),
    supabaseAdmin
      .from('exercise_catalog')
      .select('name, primary_muscle, movement_pattern'),
  ]);

  if (wErr) return databaseError(wErr, 'Could not load workout analytics.');
  if (nErr) return databaseError(nErr, 'Could not load nutrition analytics.');
  if (wtErr) return databaseError(wtErr, 'Could not load weight analytics.');

  const muscleByName = new Map<string, string>();
  for (const c of (catalogRows ?? []) as Array<{ name: string; primary_muscle: string }>) {
    muscleByName.set(c.name.toLowerCase(), c.primary_muscle);
  }

  const workingLogs = ((workoutLogs ?? []) as WorkoutLogRow[]).filter((l) => !l.is_warmup);
  const cutoff7d = isoDaysAgo(7);
  const cutoff28d = isoDaysAgo(28);

  // 1. Workouts completed in last 7d vs target
  const workoutDays7d = new Set(
    workingLogs.filter((l) => l.logged_at >= cutoff7d).map((l) => l.logged_at.slice(0, 10))
  );
  const daysPerWeekTarget = Number(profile?.days_per_week ?? 4);

  // 2. Muscle-Group Volume (last 7 days, working sets only)
  const muscleMap: Record<string, { muscle: string; working_sets: number; volume_kg: number }> = {};
  for (const l of workingLogs) {
    if (l.logged_at < cutoff7d) continue;
    const muscle = muscleByName.get(l.exercise_name.toLowerCase()) ?? 'other';
    if (!muscleMap[muscle]) {
      muscleMap[muscle] = { muscle, working_sets: 0, volume_kg: 0 };
    }
    muscleMap[muscle].working_sets += 1;
    muscleMap[muscle].volume_kg += Math.round(Number(l.weight_kg || 0) * Number(l.reps || 0));
  }
  const muscleVolume = Object.values(muscleMap).sort((a, b) => b.working_sets - a.working_sets);

  // 3. Strength Progression (28d session e1RM trends)
  const byExercise = new Map<string, Map<string, { e1rm: number; weight: number; isPr: boolean }>>();
  for (const l of workingLogs) {
    if (l.logged_at < cutoff28d) continue;
    const dateKey = l.logged_at.slice(0, 10);
    const e1rm = Number(l.e1rm ?? calculateEpley1RM(Number(l.weight_kg), Number(l.reps)));
    let dateMap = byExercise.get(l.exercise_name);
    if (!dateMap) {
      dateMap = new Map();
      byExercise.set(l.exercise_name, dateMap);
    }
    const existing = dateMap.get(dateKey);
    if (!existing || e1rm > existing.e1rm) {
      dateMap.set(dateKey, {
        e1rm,
        weight: Number(l.weight_kg),
        isPr: Boolean(l.is_pr) || Boolean(existing?.isPr),
      });
    } else if (l.is_pr) {
      existing.isPr = true;
    }
  }

  const strengthProgression = Array.from(byExercise.entries())
    .map(([name, dateMap]) => {
      const points = Array.from(dateMap.entries()).map(([date, val]) => ({
        date,
        e1rm: val.e1rm,
        weight_kg: val.weight,
      }));
      const firstE1rm = points[0]?.e1rm ?? 0;
      const latestE1rm = points[points.length - 1]?.e1rm ?? 0;
      const bestE1rm = Math.max(...points.map((p) => p.e1rm), 0);
      const hasPr = Array.from(dateMap.values()).some((v) => v.isPr);
      return {
        exercise_name: name,
        current_e1rm: latestE1rm,
        best_e1rm: bestE1rm,
        delta_4w_kg: Math.round((latestE1rm - firstE1rm) * 10) / 10,
        has_pr: hasPr,
        trend: points.slice(-8),
      };
    })
    .sort((a, b) => b.best_e1rm - a.best_e1rm)
    .slice(0, 6);

  // 4. Nutrition Adherence (last 14 days within ±10% of target_calories)
  const fallbackTargets = calculateNutritionTargets({
    weight_kg: Number(profile?.weight_kg ?? 70),
    height_cm: Number(profile?.height_cm ?? 170),
    age: Number(profile?.age ?? 25),
    gender: (profile?.gender ?? 'male') as Gender,
    activity_level: (profile?.activity_level ?? 'moderate') as ActivityLevel,
    goal: (profile?.goal ?? 'muscle_gain') as FitnessGoal,
  });
  const targetCalories = Number(profile?.target_calories ?? fallbackTargets.target_calories);
  const targetProteinG = Number(profile?.target_protein_g ?? fallbackTargets.target_protein_g);
  const dailyCalMap = new Map<string, number>();
  const dailyProMap = new Map<string, number>();
  for (const row of (nutritionLogs ?? []) as NutritionLogRow[]) {
    dailyCalMap.set(row.log_date, (dailyCalMap.get(row.log_date) ?? 0) + Number(row.calories || 0));
    dailyProMap.set(row.log_date, (dailyProMap.get(row.log_date) ?? 0) + Number(row.protein_g || 0));
  }
  const loggedDays14d = dailyCalMap.size;
  let onTargetDays = 0;
  for (const cal of dailyCalMap.values()) {
    if (cal >= targetCalories * 0.9 && cal <= targetCalories * 1.1) {
      onTargetDays += 1;
    }
  }
  const nutritionAdherencePct =
    loggedDays14d > 0 ? Math.round((onTargetDays / 14) * 100) : 0;

  // 5. Weight Trend (7d EMA & weekly rate)
  const weights = (weightLogs ?? []) as WeightLogRow[];
  const weighIns7d = weights.filter((w) => w.log_date >= dateDaysAgo(7)).length;
  const latestWeight = weights[weights.length - 1] ?? null;
  const latestEma = latestWeight ? Number(latestWeight.ema_7d ?? latestWeight.weight_kg) : null;
  const baselineRow = weights.find((w) => w.log_date >= dateDaysAgo(14)) ?? weights[0] ?? null;
  const baselineEma = baselineRow ? Number(baselineRow.ema_7d ?? baselineRow.weight_kg) : null;
  const daysSpan =
    latestWeight && baselineRow
      ? Math.max(
          1,
          (new Date(latestWeight.log_date).getTime() - new Date(baselineRow.log_date).getTime()) /
            86_400_000
        )
      : 7;
  const weeklyRateKg =
    latestEma !== null && baselineEma !== null && weights.length >= 2
      ? Math.round(((latestEma - baselineEma) / (daysSpan / 7)) * 100) / 100
      : null;

  // 6. Explainable 14-Day Calorie Adjustment Suggestion
  const goal = String(profile?.goal ?? 'muscle_gain') as FitnessGoal;
  let adaptation: {
    action: 'decrease' | 'increase' | 'hold';
    delta_kcal: number;
    reason: string;
    can_apply: boolean;
  } = {
    action: 'hold',
    delta_kcal: 0,
    reason:
      weighIns7d < 5 || nutritionAdherencePct < 75
        ? 'Log ≥5 weigh-ins/week and ≥75% nutrition adherence over 14 days to unlock calorie adaptation.'
        : 'Progress is on track — no calorie adjustment needed right now.',
    can_apply: false,
  };

  if (weighIns7d >= 5 && nutritionAdherencePct >= 75 && weeklyRateKg !== null) {
    if (goal === 'fat_loss' && weeklyRateKg > -0.15) {
      adaptation = {
        action: 'decrease',
        delta_kcal: -125,
        reason: `Weight trend is ${weeklyRateKg >= 0 ? '+' : ''}${weeklyRateKg} kg/wk (<0.15 kg/wk loss) with ${nutritionAdherencePct}% adherence. Suggest -125 kcal/day.`,
        can_apply: true,
      };
    } else if ((goal === 'muscle_gain' || goal === 'bodybuilding') && weeklyRateKg > 0.5) {
      adaptation = {
        action: 'decrease',
        delta_kcal: -125,
        reason: `Weight is rising at +${weeklyRateKg} kg/wk (>0.5 kg/wk target). Suggest -125 kcal/day to keep gains lean.`,
        can_apply: true,
      };
    } else if ((goal === 'muscle_gain' || goal === 'bodybuilding') && weeklyRateKg < 0.1) {
      const stalledLifts = strengthProgression.filter((s) => s.delta_4w_kg <= 0).length;
      if (stalledLifts >= 1 || strengthProgression.length === 0) {
        adaptation = {
          action: 'increase',
          delta_kcal: 125,
          reason: `Weight trend stalled (+${weeklyRateKg} kg/wk) with flat lift progression. Suggest +125 kcal/day.`,
          can_apply: true,
        };
      }
    }
  }

  // 7. Deload / Recovery Flag
  let droppedLifts = 0;
  for (const s of strengthProgression) {
    if (s.trend.length >= 3) {
      const n = s.trend.length;
      if (s.trend[n - 1].e1rm < s.trend[n - 2].e1rm && s.trend[n - 2].e1rm < s.trend[n - 3].e1rm) {
        droppedLifts += 1;
      }
    }
  }
  const activeWeeks = new Set(workingLogs.map((l) => l.logged_at.slice(0, 10).slice(0, 7) + Math.floor(new Date(l.logged_at).getDate() / 7))).size;
  const deloadRecommended = droppedLifts >= 2 || activeWeeks >= 5;
  const deload = {
    recommended: deloadRecommended,
    reason:
      droppedLifts >= 2
        ? `${droppedLifts} lifts dropped for 2 consecutive sessions — take a 1-week deload (-35% volume or -10% load).`
        : activeWeeks >= 5
          ? '5+ weeks of consistent training — consider a 1-week deload (-35% volume) to dissipate fatigue.'
          : null,
  };

  // 8. Chronological Activity History Timeline (last 14 active dates)
  const workoutByDate = new Map<
    string,
    { exercises: Set<string>; working_sets: number; volume_kg: number; prs: number }
  >();
  for (const l of workingLogs) {
    if (l.logged_at < cutoff28d) continue;
    const d = l.logged_at.slice(0, 10);
    const entry = workoutByDate.get(d) ?? {
      exercises: new Set<string>(),
      working_sets: 0,
      volume_kg: 0,
      prs: 0,
    };
    entry.exercises.add(l.exercise_name);
    entry.working_sets += 1;
    entry.volume_kg += Math.round(Number(l.weight_kg || 0) * Number(l.reps || 0));
    if (l.is_pr) entry.prs += 1;
    workoutByDate.set(d, entry);
  }

  const allDates = new Set<string>([...workoutByDate.keys(), ...dailyCalMap.keys()]);
  const activityTimeline = Array.from(allDates)
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, 14)
    .map((date) => {
      const w = workoutByDate.get(date);
      const cal = dailyCalMap.get(date);
      const pro = dailyProMap.get(date);
      return {
        date,
        workout: w
          ? {
              exercises_count: w.exercises.size,
              exercises_preview: Array.from(w.exercises).slice(0, 3),
              working_sets: w.working_sets,
              volume_kg: w.volume_kg,
              prs: w.prs,
            }
          : null,
        nutrition:
          cal !== undefined
            ? {
                calories: Math.round(cal),
                protein_g: Math.round((pro ?? 0) * 10) / 10,
                target_calories: targetCalories,
                target_protein_g: targetProteinG,
              }
            : null,
      };
    });

  return NextResponse.json({
    ok: true,
    summary: {
      workouts_7d: workoutDays7d.size,
      workouts_target: daysPerWeekTarget,
      nutrition_adherence_pct: nutritionAdherencePct,
      target_calories: targetCalories,
      latest_ema_kg: latestEma,
      weekly_rate_kg: weeklyRateKg,
      weigh_ins_7d: weighIns7d,
    },
    adaptation,
    deload,
    strength_progression: strengthProgression,
    muscle_volume: muscleVolume,
    weight_trend: weights,
    activity_timeline: activityTimeline,
  });
}

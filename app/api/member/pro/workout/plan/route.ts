import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';

interface PlanExerciseShape {
  slug?: string;
  name: string;
  primary_muscle?: string;
  sets: number;
  target_sets?: number;
  rep_min?: number;
  rep_max?: number;
  reps: string;
  target_rir?: number;
  default_increment_kg?: number;
  suggested_load: string;
  rest_seconds: number;
  alternatives?: Array<{ slug: string; name: string; default_increment_kg: number }>;
}

interface PlanDayShape {
  day: string;
  focus: string;
  exercises: PlanExerciseShape[];
}

/**
 * PATCH /api/member/pro/workout/plan
 * Lets members add, remove, replace (with catalog alternative), or reorder exercises in their active plan.
 */
export async function PATCH(request: Request) {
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

  const action = String(body.action ?? '').trim().toLowerCase();
  if (!['add', 'remove', 'replace', 'reorder'].includes(action)) {
    return badRequest("action must be 'add', 'remove', 'replace', or 'reorder'.");
  }

  const dayIndex = Number.parseInt(String(body.day_index ?? '0'), 10);
  if (!Number.isInteger(dayIndex) || dayIndex < 0) {
    return badRequest('day_index must be a non-negative integer.');
  }

  let planQuery = supabaseAdmin
    .from('member_workout_plans')
    .select('id, goal, split_name, plan_json')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId);

  if (isUuid(body.plan_id)) {
    planQuery = planQuery.eq('id', body.plan_id);
  } else {
    planQuery = planQuery.eq('is_active', true).order('created_at', { ascending: false }).limit(1);
  }

  const { data: planRow, error: planErr } = await planQuery.maybeSingle();
  if (planErr) return databaseError(planErr, 'Could not load workout plan.');
  if (!planRow) return NextResponse.json({ ok: false, error: 'Active plan not found.' }, { status: 404 });

  const planJson = (planRow.plan_json ?? {}) as {
    split_name?: string;
    summary?: string;
    days?: PlanDayShape[];
  };
  const days = Array.isArray(planJson.days) ? [...planJson.days] : [];
  if (dayIndex >= days.length) {
    return badRequest('day_index out of range.');
  }

  const targetDay = { ...days[dayIndex], exercises: [...(days[dayIndex].exercises ?? [])] };

  if (action === 'add' || action === 'replace') {
    const slug = String(body.exercise_slug ?? '').trim();
    const customName = String(body.exercise_name ?? '').trim();

    let newEx: PlanExerciseShape | null = null;
    if (slug) {
      const { data: catRows } = await supabaseAdmin
        .from('exercise_catalog')
        .select('slug, name, primary_muscle, default_increment_kg, alternatives');
      const typedCatalog = (catRows ?? []) as Array<{
        slug: string;
        name: string;
        primary_muscle: string;
        default_increment_kg: number;
        alternatives: string[] | null;
      }>;
      const bySlug = new Map(typedCatalog.map((c) => [c.slug, c]));
      const catEx = bySlug.get(slug);
      if (!catEx) return badRequest('Exercise not found in catalog.');

      const alts = ((catEx.alternatives as string[] | null) ?? [])
        .map((s) => bySlug.get(s))
        .filter((a): a is NonNullable<typeof a> => Boolean(a))
        .slice(0, 3)
        .map((a) => ({
          slug: a.slug,
          name: a.name,
          default_increment_kg: Number(a.default_increment_kg || 2.5),
        }));

      newEx = {
        slug: catEx.slug,
        name: catEx.name,
        primary_muscle: catEx.primary_muscle,
        sets: 3,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
        reps: '8-12',
        target_rir: 1,
        default_increment_kg: Number(catEx.default_increment_kg || 2.5),
        suggested_load: 'RIR 1',
        rest_seconds: 90,
        alternatives: alts,
      };
    } else if (customName) {
      newEx = {
        slug: customName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        name: customName.slice(0, 100),
        primary_muscle: 'custom',
        sets: 3,
        target_sets: 3,
        rep_min: 8,
        rep_max: 12,
        reps: '8-12',
        target_rir: 1,
        default_increment_kg: 2.5,
        suggested_load: 'Custom',
        rest_seconds: 90,
        alternatives: [],
      };
    } else {
      return badRequest('exercise_slug or exercise_name is required.');
    }

    if (action === 'add') {
      targetDay.exercises.push(newEx);
    } else {
      const replaceIdx = Number.parseInt(String(body.replace_index ?? '-1'), 10);
      if (!Number.isInteger(replaceIdx) || replaceIdx < 0 || replaceIdx >= targetDay.exercises.length) {
        return badRequest('replace_index out of range.');
      }
      const prev = targetDay.exercises[replaceIdx];
      targetDay.exercises[replaceIdx] = {
        ...newEx,
        sets: prev.sets,
        target_sets: prev.target_sets ?? prev.sets,
        rep_min: prev.rep_min ?? 8,
        rep_max: prev.rep_max ?? 12,
        reps: prev.reps,
        target_rir: prev.target_rir ?? 1,
        rest_seconds: prev.rest_seconds,
      };
    }
  } else if (action === 'remove') {
    const idx = Number.parseInt(String(body.exercise_index ?? '-1'), 10);
    if (!Number.isInteger(idx) || idx < 0 || idx >= targetDay.exercises.length) {
      return badRequest('exercise_index out of range.');
    }
    targetDay.exercises.splice(idx, 1);
  } else if (action === 'reorder') {
    const fromIdx = Number.parseInt(String(body.from_index ?? '-1'), 10);
    const toIdx = Number.parseInt(String(body.to_index ?? '-1'), 10);
    if (
      !Number.isInteger(fromIdx) ||
      !Number.isInteger(toIdx) ||
      fromIdx < 0 ||
      toIdx < 0 ||
      fromIdx >= targetDay.exercises.length ||
      toIdx >= targetDay.exercises.length
    ) {
      return badRequest('from_index / to_index out of range.');
    }
    const [moved] = targetDay.exercises.splice(fromIdx, 1);
    targetDay.exercises.splice(toIdx, 0, moved);
  }

  days[dayIndex] = targetDay;
  const updatedJson = { ...planJson, days };

  const { data: updated, error: updErr } = await supabaseAdmin
    .from('member_workout_plans')
    .update({ plan_json: updatedJson })
    .eq('id', planRow.id)
    .eq('tenant_id', ctx.tenantId)
    .select('id, goal, split_name, plan_json, created_at')
    .single();

  if (updErr) return databaseError(updErr, 'Could not update workout plan.');
  return NextResponse.json({ ok: true, plan: updated });
}

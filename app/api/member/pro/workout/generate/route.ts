import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';
import {
  selectWorkoutSplit,
  type FitnessExperience,
  type FitnessGoal,
} from '@/lib/fitness-math';

interface CatalogExercise {
  id: string;
  slug: string;
  name: string;
  movement_pattern: string | null;
  primary_muscle: string;
  secondary_muscles: string[];
  equipment: string[];
  contraindications: string[];
  default_increment_kg: number;
  instructions: string | null;
  alternatives: string[];
}

export interface PlanExerciseAlternative {
  slug: string;
  name: string;
  default_increment_kg: number;
}

export interface PlanExercise {
  slug: string;
  name: string;
  primary_muscle: string;
  sets: number;
  target_sets: number;
  rep_min: number;
  rep_max: number;
  reps: string;
  target_rir: number;
  default_increment_kg: number;
  suggested_load: string;
  rest_seconds: number;
  alternatives: PlanExerciseAlternative[];
}

export interface PlanDay {
  day: string;
  focus: string;
  exercises: PlanExercise[];
}

const VALID_GOALS = new Set<FitnessGoal>([
  'bodybuilding',
  'muscle_gain',
  'powerlifting',
  'strength',
  'fat_loss',
]);
const VALID_EXPERIENCE = new Set<FitnessExperience>(['beginner', 'intermediate', 'advanced']);

const DAY_PATTERNS: Record<string, string[][]> = {
  'Full Body A': [['horizontal_push'], ['squat'], ['vertical_pull'], ['hinge'], ['isolation_shoulder'], ['anti_extension']],
  'Full Body B': [['incline_push'], ['hinge'], ['horizontal_pull'], ['squat'], ['elbow_flexion'], ['ankle_plantarflexion']],
  'Full Body C': [['vertical_push'], ['squat'], ['vertical_pull'], ['horizontal_adduction'], ['elbow_extension'], ['anti_extension']],
  'Upper A': [['horizontal_push'], ['horizontal_pull'], ['incline_push'], ['vertical_pull'], ['isolation_shoulder'], ['elbow_extension']],
  'Lower A': [['squat'], ['hinge'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  'Upper B': [['vertical_push'], ['vertical_pull'], ['horizontal_adduction'], ['horizontal_pull'], ['elbow_flexion'], ['elbow_extension']],
  'Lower B': [['hinge'], ['squat'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  Push: [['horizontal_push'], ['incline_push'], ['vertical_push'], ['isolation_shoulder'], ['horizontal_adduction'], ['elbow_extension']],
  'Push A': [['horizontal_push'], ['incline_push'], ['vertical_push'], ['isolation_shoulder'], ['elbow_extension']],
  'Push B': [['incline_push'], ['horizontal_adduction'], ['vertical_push'], ['isolation_shoulder'], ['elbow_extension']],
  Pull: [['vertical_pull'], ['horizontal_pull'], ['hinge'], ['elbow_flexion'], ['anti_extension']],
  'Pull A': [['vertical_pull'], ['horizontal_pull'], ['elbow_flexion'], ['anti_extension']],
  'Pull B': [['horizontal_pull'], ['vertical_pull'], ['hinge'], ['elbow_flexion']],
  Legs: [['squat'], ['hinge'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  'Legs A': [['squat'], ['hinge'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  'Legs B': [['hinge'], ['squat'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  Upper: [['horizontal_push'], ['horizontal_pull'], ['vertical_push'], ['vertical_pull'], ['elbow_flexion'], ['elbow_extension']],
  Lower: [['squat'], ['hinge'], ['knee_flexion'], ['ankle_plantarflexion'], ['anti_extension']],
  Chest: [['horizontal_push'], ['incline_push'], ['horizontal_adduction'], ['elbow_extension']],
  Back: [['vertical_pull'], ['horizontal_pull'], ['hinge'], ['anti_extension']],
  Shoulders: [['vertical_push'], ['isolation_shoulder'], ['horizontal_pull']],
  Arms: [['elbow_flexion'], ['elbow_extension'], ['anti_extension']],
  'Chest & Back A': [['horizontal_push'], ['vertical_pull'], ['incline_push'], ['horizontal_pull'], ['horizontal_adduction']],
  'Chest & Back B': [['incline_push'], ['horizontal_pull'], ['horizontal_push'], ['vertical_pull'], ['horizontal_adduction']],
  'Shoulders & Arms A': [['vertical_push'], ['isolation_shoulder'], ['elbow_flexion'], ['elbow_extension'], ['anti_extension']],
  'Shoulders & Arms B': [['vertical_push'], ['isolation_shoulder'], ['elbow_extension'], ['elbow_flexion'], ['anti_extension']],
};

function buildCatalogPlan(
  catalog: CatalogExercise[],
  goal: FitnessGoal,
  experience: ExperienceLevel,
  daysPerWeek: number,
  durationMin: number,
  availableEquipment: string[],
  injuries: string[],
  preferredSplit?: string | null,
  customDayFocuses?: string[] | null
) {
  const split = selectWorkoutSplit(daysPerWeek, goal, experience, preferredSplit, customDayFocuses);
  const injurySet = new Set(injuries.map((i) => i.toLowerCase()));
  const equipSet = new Set(availableEquipment.map((e) => e.toLowerCase()));

  const eligible = catalog.filter((ex) => {
    if (injurySet.size > 0 && ex.contraindications.some((c) => injurySet.has(c.toLowerCase()))) {
      return false;
    }
    if (equipSet.size > 0 && ex.equipment.length > 0) {
      const hasMatch = ex.equipment.some((e) => equipSet.has(e.toLowerCase()));
      if (!hasMatch && !ex.equipment.includes('bodyweight')) return false;
    }
    return true;
  });

  const pool = eligible.length >= 6 ? eligible : catalog;
  const bySlug = new Map(catalog.map((c) => [c.slug, c]));

  const isStrength = goal === 'powerlifting' || goal === 'strength';
  const isFatLoss = goal === 'fat_loss';
  const targetSets = experience === 'beginner' ? 3 : 4;
  const repMin = isStrength ? 3 : isFatLoss ? 12 : 8;
  const repMax = isStrength ? 6 : isFatLoss ? 15 : 12;
  const targetRir = isStrength ? 2 : 1;
  const restCompound = isStrength ? 180 : isFatLoss ? 60 : 90;
  const restIso = isStrength ? 90 : isFatLoss ? 45 : 60;
  const maxPerDay = durationMin <= 45 ? 4 : durationMin <= 75 ? 5 : 6;

  const days: PlanDay[] = split.day_labels.map((label, idx) => {
    const patterns = DAY_PATTERNS[label] ?? DAY_PATTERNS['Full Body A'];
    const picked: CatalogExercise[] = [];
    const usedSlugs = new Set<string>();

    for (const patGroup of patterns) {
      if (picked.length >= maxPerDay) break;
      const candidate =
        pool.find((ex) => patGroup.includes(ex.movement_pattern ?? '') && !usedSlugs.has(ex.slug)) ??
        pool.find((ex) => !usedSlugs.has(ex.slug));
      if (candidate) {
        picked.push(candidate);
        usedSlugs.add(candidate.slug);
      }
    }

    const exercises: PlanExercise[] = picked.map((ex, exIdx) => {
      const isCompound = exIdx < 2;
      const alts: PlanExerciseAlternative[] = ex.alternatives
        .map((s) => bySlug.get(s))
        .filter((a): a is CatalogExercise => Boolean(a))
        .slice(0, 3)
        .map((a) => ({
          slug: a.slug,
          name: a.name,
          default_increment_kg: Number(a.default_increment_kg || 2.5),
        }));

      // Add up to 3 fallback same-muscle alternatives if fewer than 2 mapped
      if (alts.length < 2) {
        for (const other of pool) {
          if (
            other.slug !== ex.slug &&
            !alts.some((a) => a.slug === other.slug) &&
            other.primary_muscle === ex.primary_muscle
          ) {
            alts.push({
              slug: other.slug,
              name: other.name,
              default_increment_kg: Number(other.default_increment_kg || 2.5),
            });
            if (alts.length >= 3) break;
          }
        }
      }

      const setsCount = isCompound ? targetSets : 3;
      return {
        slug: ex.slug,
        name: ex.name,
        primary_muscle: ex.primary_muscle,
        sets: setsCount,
        target_sets: setsCount,
        rep_min: repMin,
        rep_max: repMax,
        reps: `${repMin}-${repMax}`,
        target_rir: targetRir,
        default_increment_kg: Number(ex.default_increment_kg || 2.5),
        suggested_load: `RIR ${targetRir}`,
        rest_seconds: isCompound ? restCompound : restIso,
        alternatives: alts,
      };
    });

    return {
      day: `Day ${idx + 1}`,
      focus: label,
      exercises,
    };
  });

  return {
    split_key: split.key,
    split_name: split.label,
    trainer_note: split.trainer_note,
    summary: split.trainer_note,
    days,
  };
}

type ExperienceLevel = FitnessExperience;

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

  const [{ data: plan }, { data: profile }, { data: catalog }] = await Promise.all([
    supabaseAdmin
      .from('member_workout_plans')
      .select('id, goal, split_name, plan_json, created_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
    supabaseAdmin
      .from('exercise_catalog')
      .select('id, slug, name, movement_pattern, primary_muscle, secondary_muscles, equipment, contraindications, default_increment_kg, instructions, alternatives')
      .order('name', { ascending: true }),
  ]);

  return NextResponse.json({
    ok: true,
    plan: plan ?? null,
    profile: profile ?? null,
    catalog: catalog ?? [],
  });
}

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

  const [{ data: existingProfile }, { data: catalogRows, error: catErr }] = await Promise.all([
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
    supabaseAdmin
      .from('exercise_catalog')
      .select('id, slug, name, movement_pattern, primary_muscle, secondary_muscles, equipment, contraindications, default_increment_kg, instructions, alternatives'),
  ]);

  if (catErr) return databaseError(catErr, 'Could not load exercise catalog.');

  const goalRaw = String(body.goal ?? existingProfile?.goal ?? 'muscle_gain')
    .trim()
    .toLowerCase() as FitnessGoal;
  const goal: FitnessGoal = VALID_GOALS.has(goalRaw) ? goalRaw : 'muscle_gain';

  const expRaw = String(body.experience ?? existingProfile?.experience ?? 'intermediate')
    .trim()
    .toLowerCase() as FitnessExperience;
  const experience: FitnessExperience = VALID_EXPERIENCE.has(expRaw) ? expRaw : 'intermediate';

  const daysPerWeek = Math.min(
    7,
    Math.max(
      1,
      Number.parseInt(String(body.days_per_week ?? existingProfile?.days_per_week ?? '4'), 10) || 4
    )
  );
  const durationMin = Math.min(
    180,
    Math.max(
      15,
      Number.parseInt(
        String(body.session_duration_min ?? existingProfile?.session_duration_min ?? '60'),
        10
      ) || 60
    )
  );

  const weightKg = Number(body.weight_kg ?? existingProfile?.weight_kg ?? 70);
  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    return badRequest('weight_kg must be between 25 and 300.');
  }
  const heightCm = Number(body.height_cm ?? existingProfile?.height_cm ?? 170);
  const safeHeight = Number.isFinite(heightCm) && heightCm >= 100 && heightCm <= 250 ? heightCm : 170;

  const equipment = Array.isArray(body.equipment)
    ? body.equipment.map(String)
    : Array.isArray(existingProfile?.equipment)
      ? existingProfile.equipment
      : [];
  const injuries = Array.isArray(body.injuries)
    ? body.injuries.map(String)
    : Array.isArray(existingProfile?.injuries)
      ? existingProfile.injuries
      : [];
  const preferredSplit =
    body.preferred_split !== undefined
      ? String(body.preferred_split ?? '').trim() || null
      : (existingProfile?.preferred_split ?? null);
  const customDayFocuses = Array.isArray(body.custom_day_focuses)
    ? body.custom_day_focuses.map(String)
    : null;

  await supabaseAdmin.from('member_fitness_profiles').upsert(
    {
      member_id: ctx.memberId,
      tenant_id: ctx.tenantId,
      weight_kg: weightKg,
      height_cm: safeHeight,
      goal,
      experience,
      days_per_week: daysPerWeek,
      session_duration_min: durationMin,
      preferred_split: preferredSplit,
      equipment,
      injuries,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'member_id' }
  );

  const planData = buildCatalogPlan(
    (catalogRows ?? []) as CatalogExercise[],
    goal,
    experience,
    daysPerWeek,
    durationMin,
    equipment,
    injuries,
    preferredSplit,
    customDayFocuses
  );

  await supabaseAdmin
    .from('member_workout_plans')
    .update({ is_active: false })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .eq('is_active', true);

  const { data: savedPlan, error: insErr } = await supabaseAdmin
    .from('member_workout_plans')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      goal,
      split_name: planData.split_name,
      plan_json: planData,
      is_active: true,
    })
    .select('id, goal, split_name, plan_json, created_at')
    .single();

  if (insErr) return databaseError(insErr, 'Could not save workout plan.');

  return NextResponse.json({
    ok: true,
    plan: savedPlan,
    catalog: catalogRows ?? [],
    source: 'catalog_engine',
  });
}

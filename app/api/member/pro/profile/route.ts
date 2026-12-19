import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';
import {
  calculateNutritionTargets,
  type ActivityLevel,
  type FitnessExperience,
  type FitnessGoal,
  type Gender,
} from '@/lib/fitness-math';

const VALID_GOALS = new Set<FitnessGoal>([
  'bodybuilding',
  'muscle_gain',
  'powerlifting',
  'strength',
  'fat_loss',
]);
const VALID_EXPERIENCE = new Set<FitnessExperience>(['beginner', 'intermediate', 'advanced']);
const VALID_ACTIVITY = new Set<ActivityLevel>([
  'sedentary',
  'light',
  'moderate',
  'active',
  'very_active',
]);
const VALID_GENDER = new Set<Gender>(['male', 'female', 'other']);
const VALID_DIET = new Set(['veg', 'eggetarian', 'non_veg']);
const VALID_BUDGET = new Set(['low', 'mid', 'high']);

/**
 * GET /api/member/pro/profile
 * Returns the member's shared fitness profile + deterministic nutrition breakdown.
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

  const [{ data: profile, error }, { data: memberRow }] = await Promise.all([
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
    supabaseAdmin
      .from('members')
      .select('age, gender')
      .eq('tenant_id', ctx.tenantId)
      .eq('id', ctx.memberId)
      .maybeSingle(),
  ]);

  if (error) return databaseError(error, 'Could not load fitness profile.');

  const weightKg = Number(profile?.weight_kg ?? 70);
  const heightCm = Number(profile?.height_cm ?? 170);
  const age = Number(profile?.age ?? memberRow?.age ?? 25);
  const genderRaw = String(profile?.gender ?? memberRow?.gender ?? 'male').toLowerCase() as Gender;
  const gender: Gender = VALID_GENDER.has(genderRaw) ? genderRaw : 'male';
  const activityRaw = String(profile?.activity_level ?? 'moderate').toLowerCase() as ActivityLevel;
  const activityLevel: ActivityLevel = VALID_ACTIVITY.has(activityRaw) ? activityRaw : 'moderate';
  const goalRaw = String(profile?.goal ?? 'muscle_gain').toLowerCase() as FitnessGoal;
  const goal: FitnessGoal = VALID_GOALS.has(goalRaw) ? goalRaw : 'muscle_gain';

  const math = calculateNutritionTargets({
    weight_kg: weightKg,
    height_cm: heightCm,
    age,
    gender,
    activity_level: activityLevel,
    goal,
  });

  return NextResponse.json({
    ok: true,
    profile: profile ?? null,
    targets: math,
  });
}

/**
 * PUT /api/member/pro/profile
 * Saves shared fitness profile, computes deterministic BMR/TDEE/macro targets, and persists them.
 */
export async function PUT(request: Request) {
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

  const weightKg = Number(body.weight_kg ?? 70);
  const heightCm = Number(body.height_cm ?? 170);
  const age = Number.parseInt(String(body.age ?? '25'), 10);

  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    return badRequest('weight_kg must be between 25 and 300.');
  }
  if (!Number.isFinite(heightCm) || heightCm < 100 || heightCm > 250) {
    return badRequest('height_cm must be between 100 and 250.');
  }
  if (!Number.isInteger(age) || age < 13 || age > 100) {
    return badRequest('age must be between 13 and 100.');
  }

  const genderRaw = String(body.gender ?? 'male').trim().toLowerCase() as Gender;
  const gender: Gender = VALID_GENDER.has(genderRaw) ? genderRaw : 'male';

  const activityRaw = String(body.activity_level ?? 'moderate').trim().toLowerCase() as ActivityLevel;
  const activityLevel: ActivityLevel = VALID_ACTIVITY.has(activityRaw) ? activityRaw : 'moderate';

  const goalRaw = String(body.goal ?? 'muscle_gain').trim().toLowerCase() as FitnessGoal;
  const goal: FitnessGoal = VALID_GOALS.has(goalRaw) ? goalRaw : 'muscle_gain';

  const expRaw = String(body.experience ?? 'intermediate').trim().toLowerCase() as FitnessExperience;
  const experience: FitnessExperience = VALID_EXPERIENCE.has(expRaw) ? expRaw : 'intermediate';

  const daysPerWeek = Math.min(7, Math.max(1, Number.parseInt(String(body.days_per_week ?? '4'), 10) || 4));
  const sessionDurationMin = Math.min(
    180,
    Math.max(15, Number.parseInt(String(body.session_duration_min ?? '60'), 10) || 60)
  );

  const dietRaw = String(body.diet_type ?? 'veg').trim().toLowerCase();
  const dietType = VALID_DIET.has(dietRaw) ? dietRaw : 'veg';

  const budgetRaw = String(body.budget_tier ?? 'mid').trim().toLowerCase();
  const budgetTier = VALID_BUDGET.has(budgetRaw) ? budgetRaw : 'mid';

  const mealsPerDay = Math.min(7, Math.max(2, Number.parseInt(String(body.meals_per_day ?? '4'), 10) || 4));
  const goalWeightKg =
    body.goal_weight_kg !== undefined && body.goal_weight_kg !== null && String(body.goal_weight_kg).trim() !== ''
      ? Number(body.goal_weight_kg)
      : null;

  const toStringArray = (val: unknown): string[] =>
    Array.isArray(val)
      ? val.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
      : [];

  const math = calculateNutritionTargets({
    weight_kg: weightKg,
    height_cm: heightCm,
    age,
    gender,
    activity_level: activityLevel,
    goal,
  });

  const payload = {
    member_id: ctx.memberId,
    tenant_id: ctx.tenantId,
    weight_kg: weightKg,
    height_cm: heightCm,
    age,
    gender,
    goal_weight_kg: goalWeightKg && Number.isFinite(goalWeightKg) ? goalWeightKg : null,
    activity_level: activityLevel,
    goal,
    experience,
    days_per_week: daysPerWeek,
    session_duration_min: sessionDurationMin,
    preferred_split: body.preferred_split ? String(body.preferred_split).trim().slice(0, 40) : null,
    equipment: toStringArray(body.equipment),
    injuries: toStringArray(body.injuries),
    allergies: toStringArray(body.allergies),
    diet_type: dietType,
    budget_tier: budgetTier,
    meals_per_day: mealsPerDay,
    bmr: math.bmr,
    tdee: math.tdee,
    target_calories: math.target_calories,
    target_protein_g: math.target_protein_g,
    target_carbs_g: math.target_carbs_g,
    target_fats_g: math.target_fats_g,
    water_target_ml: math.water_target_ml,
    updated_at: new Date().toISOString(),
  };

  const { data: saved, error } = await supabaseAdmin
    .from('member_fitness_profiles')
    .upsert(payload, { onConflict: 'member_id' })
    .select('*')
    .single();

  if (error) return databaseError(error, 'Could not save fitness profile.');

  return NextResponse.json({
    ok: true,
    profile: saved,
    targets: math,
  });
}

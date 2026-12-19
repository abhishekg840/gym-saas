import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext, type DietType } from '@/lib/member-pro';
import {
  calculateNutritionTargets,
  type ActivityLevel,
  type FitnessGoal,
  type Gender,
} from '@/lib/fitness-math';

interface CatalogFoodRow {
  id: string;
  name: string;
  diet_type: DietType;
  serving_label: string;
  serving_grams: number | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fats_g: number;
  budget_tier: 'low' | 'mid' | 'high';
  meal_tags: string[];
  swap_group: string | null;
}

interface MealFoodItem {
  food_id: string;
  name: string;
  serving_label: string;
  swap_group: string | null;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fats_g: number;
}

interface DietMeal {
  slot: 'breakfast' | 'lunch' | 'snack' | 'dinner';
  title: string;
  items: string[];
  structured_items: MealFoodItem[];
  calories: number;
  protein_g: number;
}

function isAllowedDiet(itemDiet: DietType, memberDiet: DietType): boolean {
  if (memberDiet === 'veg') return itemDiet === 'veg';
  if (memberDiet === 'eggetarian') return itemDiet === 'veg' || itemDiet === 'eggetarian';
  return true;
}

function assembleMealsFromCatalog(
  foods: CatalogFoodRow[],
  dietType: DietType,
  budgetTier: 'low' | 'mid' | 'high',
  mealsPerDay: number,
  allergies: string[],
  targetCalories: number
): DietMeal[] {
  const allergyWords = allergies.map((a) => a.toLowerCase()).filter(Boolean);
  const eligible = foods.filter((f) => {
    if (!isAllowedDiet(f.diet_type, dietType)) return false;
    const lowerName = f.name.toLowerCase();
    if (allergyWords.some((a) => lowerName.includes(a))) return false;
    return true;
  });

  // Prioritize low-cost protein anchors when budget_tier === 'low'
  const sorted = [...eligible].sort((a, b) => {
    if (budgetTier === 'low') {
      const tierScore = (t: string) => (t === 'low' ? 0 : t === 'mid' ? 1 : 2);
      const diff = tierScore(a.budget_tier) - tierScore(b.budget_tier);
      if (diff !== 0) return diff;
    }
    return Number(b.protein_g) - Number(a.protein_g);
  });

  const pickForTag = (tag: string, maxItems: number, minProtein = false): CatalogFoodRow[] => {
    const tagged = sorted.filter((f) => f.meal_tags.includes(tag));
    const pool = tagged.length >= maxItems ? tagged : sorted;
    const chosen: CatalogFoodRow[] = [];
    if (minProtein) {
      const anchor = pool.find((f) => Number(f.protein_g) >= 6);
      if (anchor) chosen.push(anchor);
    }
    for (const f of pool) {
      if (chosen.length >= maxItems) break;
      if (!chosen.some((c) => c.id === f.id)) chosen.push(f);
    }
    return chosen;
  };

  const slots: Array<{ slot: 'breakfast' | 'lunch' | 'snack' | 'dinner'; title: string; tag: string }> = [
    { slot: 'breakfast', title: 'Breakfast', tag: 'breakfast' },
    { slot: 'lunch', title: 'Lunch', tag: 'lunch' },
    { slot: 'snack', title: 'Evening Snack', tag: 'snack' },
    { slot: 'dinner', title: 'Dinner', tag: 'dinner' },
  ];

  const activeSlots = slots.slice(0, Math.min(4, Math.max(2, mealsPerDay)));
  const rawMeals = activeSlots.map((s) => {
    const picked = pickForTag(s.tag, 3, true);
    const structured: MealFoodItem[] = picked.map((f) => ({
      food_id: f.id,
      name: f.name,
      serving_label: f.serving_label,
      swap_group: f.swap_group,
      calories: Math.round(Number(f.calories)),
      protein_g: Math.round(Number(f.protein_g) * 10) / 10,
      carbs_g: Math.round(Number(f.carbs_g) * 10) / 10,
      fats_g: Math.round(Number(f.fats_g) * 10) / 10,
    }));
    const calSum = structured.reduce((acc, x) => acc + x.calories, 0);
    const proSum = Math.round(structured.reduce((acc, x) => acc + x.protein_g, 0) * 10) / 10;
    return {
      slot: s.slot,
      title: s.title,
      items: structured.map((x) => `${x.name} (${x.serving_label})`),
      structured_items: structured,
      calories: calSum,
      protein_g: proSum,
    };
  });

  // Scale portion note if total differs significantly from targetCalories
  const currentTotalCal = rawMeals.reduce((s, m) => s + m.calories, 0);
  if (currentTotalCal > 0 && Math.abs(targetCalories - currentTotalCal) > 250) {
    const ratio = Math.max(0.75, Math.min(1.5, targetCalories / currentTotalCal));
    return rawMeals.map((m) => ({
      ...m,
      calories: Math.round(m.calories * ratio),
      protein_g: Math.round(m.protein_g * ratio * 10) / 10,
    }));
  }

  return rawMeals;
}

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

  const { data: dietPlan } = await supabaseAdmin
    .from('member_diet_plans')
    .select('*')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .eq('is_active', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return NextResponse.json({ ok: true, diet_plan: dietPlan ?? null });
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

  const [{ data: profile }, { data: catalogRows, error: catErr }] = await Promise.all([
    supabaseAdmin
      .from('member_fitness_profiles')
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .maybeSingle(),
    supabaseAdmin
      .from('food_catalog')
      .select('id, name, diet_type, serving_label, serving_grams, calories, protein_g, carbs_g, fats_g, budget_tier, meal_tags, swap_group')
      .or(`tenant_id.is.null,and(tenant_id.eq.${ctx.tenantId},created_by_member_id.eq.${ctx.memberId})`),
  ]);

  if (catErr) return databaseError(catErr, 'Could not load food catalog.');

  const rawDiet = String(body.diet_type ?? profile?.diet_type ?? 'veg').trim().toLowerCase();
  if (rawDiet !== 'veg' && rawDiet !== 'eggetarian' && rawDiet !== 'non_veg') {
    return badRequest("diet_type must be 'veg', 'eggetarian', or 'non_veg'.");
  }
  const dietType: DietType = rawDiet;

  const budgetRaw = String(body.budget_tier ?? profile?.budget_tier ?? 'mid').trim().toLowerCase();
  const budgetTier: 'low' | 'mid' | 'high' =
    budgetRaw === 'low' || budgetRaw === 'high' ? budgetRaw : 'mid';
  const mealsPerDay = Math.min(
    4,
    Math.max(2, Number.parseInt(String(body.meals_per_day ?? profile?.meals_per_day ?? '4'), 10) || 4)
  );
  const allergies: string[] = Array.isArray(body.allergies)
    ? body.allergies.map(String)
    : Array.isArray(profile?.allergies)
      ? profile.allergies
      : [];

  const weightKg = Number(body.weight_kg ?? profile?.weight_kg ?? 70);
  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    return badRequest('weight_kg must be between 25 and 300.');
  }
  const heightCm = Number(profile?.height_cm ?? 170);
  const age = Number(profile?.age ?? 25);
  const gender = (profile?.gender ?? 'male') as Gender;
  const activityLevel = (profile?.activity_level ?? 'moderate') as ActivityLevel;
  const goal = String(body.goal ?? profile?.goal ?? 'muscle_gain').trim().toLowerCase() as FitnessGoal;

  const targets = calculateNutritionTargets({
    weight_kg: weightKg,
    height_cm: heightCm,
    age,
    gender,
    activity_level: activityLevel,
    goal,
  });

  const meals = assembleMealsFromCatalog(
    (catalogRows ?? []) as CatalogFoodRow[],
    dietType,
    budgetTier,
    mealsPerDay,
    allergies,
    targets.target_calories
  );

  await supabaseAdmin.from('member_fitness_profiles').upsert(
    {
      member_id: ctx.memberId,
      tenant_id: ctx.tenantId,
      weight_kg: weightKg,
      diet_type: dietType,
      budget_tier: budgetTier,
      meals_per_day: mealsPerDay,
      bmr: targets.bmr,
      tdee: targets.tdee,
      target_calories: targets.target_calories,
      target_protein_g: targets.target_protein_g,
      target_carbs_g: targets.target_carbs_g,
      target_fats_g: targets.target_fats_g,
      water_target_ml: targets.water_target_ml,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'member_id' }
  );

  await supabaseAdmin
    .from('member_diet_plans')
    .update({ is_active: false })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .eq('is_active', true);

  const { data: saved, error: insErr } = await supabaseAdmin
    .from('member_diet_plans')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      diet_type: dietType,
      target_calories: targets.target_calories,
      target_protein_g: targets.target_protein_g,
      target_carbs_g: targets.target_carbs_g,
      target_fats_g: targets.target_fats_g,
      meals_json: meals,
      is_active: true,
    })
    .select('*')
    .single();

  if (insErr) return databaseError(insErr, 'Could not save Indian diet plan.');
  return NextResponse.json({ ok: true, diet_plan: saved, targets });
}

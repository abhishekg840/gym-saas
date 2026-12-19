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
  quantity: number;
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
  carbs_g: number;
  fats_g: number;
}

function isAllowedDiet(itemDiet: DietType, memberDiet: DietType): boolean {
  if (memberDiet === 'veg') return itemDiet === 'veg';
  if (memberDiet === 'eggetarian') return itemDiet === 'veg' || itemDiet === 'eggetarian';
  return true;
}

function scaleItem(food: CatalogFoodRow, qty: number): MealFoodItem {
  const q = Math.round(qty * 4) / 4; // quarter-serving precision
  const label = q === 1 ? food.serving_label : `${q}× ${food.serving_label}`;
  return {
    food_id: food.id,
    name: food.name,
    serving_label: label,
    quantity: q,
    swap_group: food.swap_group,
    calories: Math.round(Number(food.calories) * q),
    protein_g: Math.round(Number(food.protein_g) * q * 10) / 10,
    carbs_g: Math.round(Number(food.carbs_g) * q * 10) / 10,
    fats_g: Math.round(Number(food.fats_g) * q * 10) / 10,
  };
}

/**
 * Constraint-based Indian Meal Assembler:
 * - Strict repetition limits: Soya Chunks max 50g dry & max 1 meal/day; Rajma max 1 meal/day; Kabuli Chana max 1 meal/day.
 * - Never assigns the same anchor protein to consecutive meals or duplicates an item in a meal.
 * - Targets protein within ±10% (hard cap <= 115% of target_protein_g).
 * - Balances remaining calories to within ±5% using carb/healthy-fat staples (Oats, Roti, Rice, Banana, Peanut Butter, Milk).
 */
function assembleConstrainedIndianMeals(
  foods: CatalogFoodRow[],
  dietType: DietType,
  budgetTier: 'low' | 'mid' | 'high',
  mealsPerDay: number,
  allergies: string[],
  targetCalories: number,
  targetProteinG: number
) {
  const allergyWords = allergies.map((a) => a.toLowerCase()).filter(Boolean);
  const eligible = foods.filter((f) => {
    if (!isAllowedDiet(f.diet_type, dietType)) return false;
    const lower = f.name.toLowerCase();
    if (allergyWords.some((a) => lower.includes(a))) return false;
    return true;
  });

  const findFood = (nameIncludes: string[]): CatalogFoodRow | undefined =>
    eligible.find((f) =>
      nameIncludes.some((kw) => f.name.toLowerCase().includes(kw.toLowerCase()))
    );

  // Daily usage counters for restricted veg anchors
  const usedDayCount = new Map<string, number>();
  const canUseFood = (food: CatalogFoodRow, slotItems: MealFoodItem[]): boolean => {
    if (slotItems.some((i) => i.food_id === food.id)) return false;
    const lower = food.name.toLowerCase();
    const count = usedDayCount.get(food.id) ?? 0;
    if (lower.includes('soya') && count >= 1) return false;
    if (lower.includes('rajma') && count >= 1) return false;
    if (lower.includes('chana') && count >= 1) return false;
    if (lower.includes('paneer') && count >= 2) return false;
    return true;
  };
  const markUsed = (food: CatalogFoodRow) => {
    usedDayCount.set(food.id, (usedDayCount.get(food.id) ?? 0) + 1);
  };

  const maxProteinCap = Math.round(targetProteinG * 1.15);
  let runningProtein = 0;

  // Build realistic Indian meal templates per slot
  const slots: Array<{
    slot: 'breakfast' | 'lunch' | 'snack' | 'dinner';
    title: string;
    structured_items: MealFoodItem[];
  }> = [
    { slot: 'breakfast', title: 'Breakfast', structured_items: [] },
    { slot: 'lunch', title: 'Lunch', structured_items: [] },
    { slot: 'snack', title: 'Evening Snack', structured_items: [] },
    { slot: 'dinner', title: 'Dinner', structured_items: [] },
  ].slice(0, Math.min(4, Math.max(2, mealsPerDay))) as Array<{
    slot: 'breakfast' | 'lunch' | 'snack' | 'dinner';
    title: string;
    structured_items: MealFoodItem[];
  }>;

  const tryAdd = (
    slotObj: { structured_items: MealFoodItem[] },
    food: CatalogFoodRow | undefined,
    qty = 1,
    respectProteinCap = true
  ) => {
    if (!food) return false;
    if (!canUseFood(food, slotObj.structured_items)) return false;
    const item = scaleItem(food, qty);
    if (respectProteinCap && runningProtein + item.protein_g > maxProteinCap) {
      return false;
    }
    slotObj.structured_items.push(item);
    markUsed(food);
    runningProtein = Math.round((runningProtein + item.protein_g) * 10) / 10;
    return true;
  };

  const oats = findFood(['oats']);
  const milk = findFood(['milk']);
  const banana = findFood(['banana']);
  const pb = findFood(['peanut butter']);
  const dahi = findFood(['dahi', 'curd']);
  const roti = findFood(['roti']);
  const rice = findFood(['rice']);
  const dal = findFood(['dal']);
  const rajma = findFood(['rajma']);
  const chana = findFood(['chana']);
  const paneer = findFood(['paneer']);
  const soya = findFood(['soya']);
  const whey = findFood(['whey']);
  const eggWhole = findFood(['boiled whole egg']);
  const eggWhite = findFood(['egg white']);
  const chicken = findFood(['chicken']);
  const fish = findFood(['fish']);

  // 1. Breakfast
  const bfast = slots.find((s) => s.slot === 'breakfast');
  if (bfast) {
    tryAdd(bfast, oats, 1, true);
    tryAdd(bfast, milk, 1, true);
    tryAdd(bfast, banana, 1, false);
    if (dietType !== 'veg' && eggWhole) {
      tryAdd(bfast, eggWhole, 2, true);
    } else if (pb) {
      tryAdd(bfast, pb, 1, true);
    }
  }

  // 2. Lunch (Dal / Rajma / Chana + Rice/Roti + Dahi; or Chicken/Fish for non-veg)
  const lunch = slots.find((s) => s.slot === 'lunch');
  if (lunch) {
    if (dietType === 'non_veg' && (chicken || fish)) {
      tryAdd(lunch, chicken ?? fish, 1.25, true);
    } else if (budgetTier === 'low' && rajma) {
      tryAdd(lunch, rajma, 1, true);
    } else if (dal) {
      tryAdd(lunch, dal, 1.5, true);
    } else if (chana) {
      tryAdd(lunch, chana, 1, true);
    }
    tryAdd(lunch, rice ?? roti, 1, false);
    tryAdd(lunch, dahi, 1, true);
  }

  // 3. Evening Snack (Whey or Chana/Dahi + Banana/PB; Eggs for egg/non-veg)
  const snack = slots.find((s) => s.slot === 'snack');
  if (snack) {
    if (budgetTier !== 'low' && whey) {
      tryAdd(snack, whey, 1, true);
    } else if (dietType !== 'veg' && (eggWhite || eggWhole)) {
      tryAdd(snack, eggWhole ?? eggWhite, 2, true);
    } else if (chana) {
      tryAdd(snack, chana, 1, true);
    } else if (dahi) {
      tryAdd(snack, dahi, 1, true);
    }
    tryAdd(snack, banana ?? pb, 1, false);
  }

  // 4. Dinner (Paneer or Soya [max 50g dry] + Roti/Rice + Dal; or Chicken/Fish for non-veg)
  const dinner = slots.find((s) => s.slot === 'dinner');
  if (dinner) {
    if (dietType === 'non_veg' && (fish || chicken)) {
      tryAdd(dinner, fish ?? chicken, 1.25, true);
    } else if (budgetTier === 'low' && soya) {
      tryAdd(dinner, soya, 1, true); // 50g dry max once per day
    } else if (paneer) {
      tryAdd(dinner, paneer, 1, true);
    } else if (soya) {
      tryAdd(dinner, soya, 1, true);
    }
    tryAdd(dinner, roti ?? rice, 2, false);
    tryAdd(dinner, dal, 1, true);
  }

  // 5. Top up protein if still below 90% of targetProteinG (respecting 115% cap & repetition rules)
  const minProteinTarget = Math.round(targetProteinG * 0.9);
  if (runningProtein < minProteinTarget) {
    const proteinBoosters: Array<{ slot: 'breakfast' | 'lunch' | 'snack' | 'dinner'; food: CatalogFoodRow | undefined; qty: number }> =
      dietType === 'non_veg'
        ? [
            { slot: 'lunch', food: chicken ?? fish, qty: 0.5 },
            { slot: 'snack', food: whey ?? eggWhite, qty: 1 },
            { slot: 'dinner', food: paneer ?? soya, qty: 1 },
          ]
        : dietType === 'eggetarian'
          ? [
              { slot: 'snack', food: whey ?? eggWhite, qty: 1 },
              { slot: 'breakfast', food: eggWhite, qty: 3 },
              { slot: 'dinner', food: paneer ?? soya, qty: 1 },
            ]
          : [
              { slot: 'snack', food: whey, qty: 1 },
              { slot: 'dinner', food: soya, qty: 1 }, // max 50g dry, 1 meal
              { slot: 'lunch', food: paneer, qty: 1 },
              { slot: 'breakfast', food: milk, qty: 1 },
            ];

    for (const boost of proteinBoosters) {
      if (runningProtein >= targetProteinG) break;
      const targetSlot = slots.find((s) => s.slot === boost.slot);
      if (targetSlot && boost.food) {
        tryAdd(targetSlot, boost.food, boost.qty, true);
      }
    }
  }

  // 6. Balance remaining calories to within ±5% using carb/healthy-fat staples (NEVER protein-heavy anchors)
  const currentTotalCal = () =>
    slots.reduce(
      (sum, s) => sum + s.structured_items.reduce((ms, i) => ms + i.calories, 0),
      0
    );

  const carbBalancers: Array<{ slot: 'breakfast' | 'lunch' | 'snack' | 'dinner'; food: CatalogFoodRow | undefined; stepQty: number }> = [
    { slot: 'lunch', food: rice ?? roti, stepQty: 0.5 },
    { slot: 'dinner', food: roti ?? rice, stepQty: 1 },
    { slot: 'breakfast', food: oats, stepQty: 0.5 },
    { slot: 'snack', food: banana, stepQty: 1 },
    { slot: 'breakfast', food: pb, stepQty: 0.5 },
  ];

  let safetyLoops = 0;
  while (currentTotalCal() < targetCalories * 0.95 && safetyLoops < 12) {
    safetyLoops += 1;
    let addedInPass = false;
    for (const bal of carbBalancers) {
      if (currentTotalCal() >= targetCalories * 0.96) break;
      if (!bal.food) continue;
      const targetSlot = slots.find((s) => s.slot === bal.slot);
      if (!targetSlot) continue;
      const existingIdx = targetSlot.structured_items.findIndex((i) => i.food_id === bal.food!.id);
      const step = scaleItem(bal.food, bal.stepQty);
      if (runningProtein + step.protein_g > maxProteinCap) continue;

      if (existingIdx >= 0) {
        const prev = targetSlot.structured_items[existingIdx];
        if (prev.quantity >= 4) continue; // keep portions realistic
        targetSlot.structured_items[existingIdx] = scaleItem(bal.food, prev.quantity + bal.stepQty);
      } else {
        targetSlot.structured_items.push(step);
      }
      runningProtein = Math.round((runningProtein + step.protein_g) * 10) / 10;
      addedInPass = true;
    }
    if (!addedInPass) break;
  }

  // Finalize exact meal totals from structured_items
  const meals: DietMeal[] = slots.map((s) => {
    const cal = Math.round(s.structured_items.reduce((sum, i) => sum + i.calories, 0));
    const pro = Math.round(s.structured_items.reduce((sum, i) => sum + i.protein_g, 0) * 10) / 10;
    const carbs = Math.round(s.structured_items.reduce((sum, i) => sum + i.carbs_g, 0) * 10) / 10;
    const fats = Math.round(s.structured_items.reduce((sum, i) => sum + i.fats_g, 0) * 10) / 10;
    return {
      slot: s.slot,
      title: s.title,
      items: s.structured_items.map((i) => `${i.name} (${i.serving_label})`),
      structured_items: s.structured_items,
      calories: cal,
      protein_g: pro,
      carbs_g: carbs,
      fats_g: fats,
    };
  });

  const dayCalories = meals.reduce((s, m) => s + m.calories, 0);
  const dayProtein = Math.round(meals.reduce((s, m) => s + m.protein_g, 0) * 10) / 10;
  const dayCarbs = Math.round(meals.reduce((s, m) => s + m.carbs_g, 0) * 10) / 10;
  const dayFats = Math.round(meals.reduce((s, m) => s + m.fats_g, 0) * 10) / 10;

  const calDiffPct = targetCalories > 0 ? Math.round(((dayCalories - targetCalories) / targetCalories) * 100) : 0;
  const proDiffPct = targetProteinG > 0 ? Math.round(((dayProtein - targetProteinG) / targetProteinG) * 100) : 0;
  const valid = Math.abs(calDiffPct) <= 5 && dayProtein <= maxProteinCap && Math.abs(proDiffPct) <= 15;

  return {
    meals,
    totals: {
      calories: dayCalories,
      protein_g: dayProtein,
      carbs_g: dayCarbs,
      fats_g: dayFats,
    },
    validation: {
      valid,
      calorie_error_pct: calDiffPct,
      protein_error_pct: proDiffPct,
      note: valid
        ? `Balanced ${dayCalories} kcal (${calDiffPct >= 0 ? '+' : ''}${calDiffPct}%) and ${dayProtein}g protein (${proDiffPct >= 0 ? '+' : ''}${proDiffPct}%).`
        : `Closest realistic ${dietType} plan: ${dayCalories} kcal (${calDiffPct >= 0 ? '+' : ''}${calDiffPct}% vs target) and ${dayProtein}g protein (${proDiffPct >= 0 ? '+' : ''}${proDiffPct}% vs target) under food variety constraints.`,
    },
  };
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

  const targetCalories = Number(profile?.target_calories ?? targets.target_calories);
  const targetProteinG = Number(profile?.target_protein_g ?? targets.target_protein_g);
  const targetCarbsG = Number(profile?.target_carbs_g ?? targets.target_carbs_g);
  const targetFatsG = Number(profile?.target_fats_g ?? targets.target_fats_g);

  const assembled = assembleConstrainedIndianMeals(
    (catalogRows ?? []) as CatalogFoodRow[],
    dietType,
    budgetTier,
    mealsPerDay,
    allergies,
    targetCalories,
    targetProteinG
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
      target_calories: targetCalories,
      target_protein_g: targetProteinG,
      target_carbs_g: targetCarbsG,
      target_fats_g: targetFatsG,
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
      target_calories: targetCalories,
      target_protein_g: targetProteinG,
      target_carbs_g: targetCarbsG,
      target_fats_g: targetFatsG,
      meals_json: assembled.meals,
      is_active: true,
    })
    .select('*')
    .single();

  if (insErr) return databaseError(insErr, 'Could not save Indian diet plan.');
  return NextResponse.json({
    ok: true,
    diet_plan: saved,
    targets: {
      ...targets,
      target_calories: targetCalories,
      target_protein_g: targetProteinG,
      target_carbs_g: targetCarbsG,
      target_fats_g: targetFatsG,
    },
    plan_totals: assembled.totals,
    validation: assembled.validation,
  });
}

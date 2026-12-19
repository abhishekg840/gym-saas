import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext, type DietType } from '@/lib/member-pro';

interface DietMeal {
  slot: 'breakfast' | 'lunch' | 'snack' | 'dinner';
  title: string;
  items: string[];
  calories: number;
  protein_g: number;
}

function computeMacroTargets(weightKg: number, goal: string) {
  const factor = goal === 'fat_loss' ? 26 : goal === 'bodybuilding' || goal === 'muscle_gain' ? 35 : 31;
  const calories = Math.round((weightKg * factor) / 10) * 10;
  const proteinG = Math.round(weightKg * (goal === 'fat_loss' ? 2.0 : 1.8));
  const fatsG = Math.round((calories * 0.25) / 9);
  const carbsG = Math.max(80, Math.round((calories - proteinG * 4 - fatsG * 9) / 4));
  return { calories, proteinG, carbsG, fatsG };
}

function buildIndianMeals(dietType: DietType, targetProtein: number, targetCalories: number): DietMeal[] {
  const scale = Math.max(0.8, Math.min(1.4, targetCalories / 2200));
  const k = (n: number) => Math.round(n * scale);

  if (dietType === 'veg') {
    return [
      {
        slot: 'breakfast',
        title: 'High-Protein Veg Breakfast',
        items: ['50g Rolled Oats in 250ml Milk + 1 Banana', '2 Besan Chillas with 100g Dahi (Curd)'],
        calories: k(540),
        protein_g: Math.round(targetProtein * 0.24),
      },
      {
        slot: 'lunch',
        title: 'Indian Dal-Paneer Lunch',
        items: ['100g Grilled/Bhurji Paneer', '1 Katori Moong/Toor Dal + 2 Whole Wheat Rotis + Salad', '100g Dahi'],
        calories: k(680),
        protein_g: Math.round(targetProtein * 0.30),
      },
      {
        slot: 'snack',
        title: 'Pre/Post-Workout Snack',
        items: ['1 Scoop Whey Protein (or 50g Soya Chunks Stir-Fry)', '1 tbsp Peanut Butter + Roasted Chana (30g)'],
        calories: k(360),
        protein_g: Math.round(targetProtein * 0.24),
      },
      {
        slot: 'dinner',
        title: 'Light Protein Dinner',
        items: ['50g Soya Chunks Curry or 100g Paneer', '1 Katori Cooked Rice or 2 Rotis + Green Sabzi'],
        calories: k(560),
        protein_g: Math.round(targetProtein * 0.22),
      },
    ];
  }

  if (dietType === 'eggetarian') {
    return [
      {
        slot: 'breakfast',
        title: 'Egg & Oats Breakfast',
        items: ['3 Boiled Whole Eggs + 2 Egg Whites (or Egg Bhurji)', '50g Oats + 1 Banana'],
        calories: k(560),
        protein_g: Math.round(targetProtein * 0.28),
      },
      {
        slot: 'lunch',
        title: 'Paneer, Dal & Curd Lunch',
        items: ['100g Paneer Bhurji + 1 Katori Dal', '2 Whole Wheat Rotis + 150g Dahi (Curd) + Salad'],
        calories: k(660),
        protein_g: Math.round(targetProtein * 0.28),
      },
      {
        slot: 'snack',
        title: 'Post-Workout Shake & Eggs',
        items: ['1 Scoop Whey Protein (or 4 Boiled Egg Whites)', '1 tbsp Peanut Butter'],
        calories: k(320),
        protein_g: Math.round(targetProtein * 0.22),
      },
      {
        slot: 'dinner',
        title: 'Egg Omelette & Soya/Dal Dinner',
        items: ['3-Egg Masala Omelette', '2 Rotis or 1 Katori Rice + Sabzi'],
        calories: k(540),
        protein_g: Math.round(targetProtein * 0.22),
      },
    ];
  }

  return [
    {
      slot: 'breakfast',
      title: 'Eggs & Oats Power Breakfast',
      items: ['3 Boiled Eggs + 2 Egg Whites', '50g Rolled Oats + 1 Banana'],
      calories: k(560),
      protein_g: Math.round(targetProtein * 0.26),
    },
    {
      slot: 'lunch',
      title: 'Chicken, Rice & Dahi Lunch',
      items: ['150g Grilled/Tandoori Chicken Breast', '1 Katori Cooked Rice + 1 Katori Dal + 100g Dahi'],
      calories: k(680),
      protein_g: Math.round(targetProtein * 0.34),
    },
    {
      slot: 'snack',
      title: 'Post-Workout Protein',
      items: ['1 Scoop Whey Protein (or 3 Boiled Egg Whites)', '1 tbsp Peanut Butter + Fruit'],
      calories: k(310),
      protein_g: Math.round(targetProtein * 0.20),
    },
    {
      slot: 'dinner',
      title: 'Lean Chicken/Fish Dinner',
      items: ['150g Chicken Breast or Fish Curry', '2 Whole Wheat Rotis + Stir-fried Vegetables'],
      calories: k(560),
      protein_g: Math.round(targetProtein * 0.20),
    },
  ];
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

  const rawDiet = String(body.diet_type ?? 'veg').trim().toLowerCase();
  if (rawDiet !== 'veg' && rawDiet !== 'eggetarian' && rawDiet !== 'non_veg') {
    return badRequest("diet_type must be 'veg', 'eggetarian', or 'non_veg'.");
  }
  const dietType: DietType = rawDiet;

  const { data: profile } = await supabaseAdmin
    .from('member_fitness_profiles')
    .select('weight_kg, goal')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .maybeSingle();

  const weightKg = Number(body.weight_kg ?? profile?.weight_kg ?? 70);
  if (!Number.isFinite(weightKg) || weightKg < 25 || weightKg > 300) {
    return badRequest('weight_kg must be between 25 and 300.');
  }
  const goal = String(body.goal ?? profile?.goal ?? 'muscle_gain').trim().toLowerCase();
  const targets = computeMacroTargets(weightKg, goal);
  const meals = buildIndianMeals(dietType, targets.proteinG, targets.calories);

  await supabaseAdmin.from('member_fitness_profiles').upsert(
    {
      member_id: ctx.memberId,
      tenant_id: ctx.tenantId,
      weight_kg: weightKg,
      diet_type: dietType,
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
      target_calories: targets.calories,
      target_protein_g: targets.proteinG,
      target_carbs_g: targets.carbsG,
      target_fats_g: targets.fatsG,
      meals_json: meals,
      is_active: true,
    })
    .select('*')
    .single();

  if (insErr) return databaseError(insErr, 'Could not save Indian diet plan.');
  return NextResponse.json({ ok: true, diet_plan: saved });
}

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import {
  INDIAN_FOOD_CATALOG,
  requireActiveMemberPro,
  resolveMemberContext,
} from '@/lib/member-pro';
import {
  calculateNutritionTargets,
  type ActivityLevel,
  type FitnessGoal,
  type Gender,
} from '@/lib/fitness-math';

const VALID_SLOTS = new Set(['breakfast', 'lunch', 'snack', 'dinner']);

/**
 * GET /api/member/pro/nutrition?date=YYYY-MM-DD
 * Returns daily food logs, macro totals, active diet targets, formula explanation, and food catalog.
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

  const dateParam = url.searchParams.get('date')?.trim() ?? '';
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
    ? dateParam
    : new Date().toISOString().slice(0, 10);

  const [{ data: logs, error }, { data: dietPlan }, { data: profile }, { data: dbCatalog }] =
    await Promise.all([
      supabaseAdmin
        .from('member_nutrition_logs')
        .select(
          'id, log_date, meal_slot, food_name, quantity_label, calories, protein_g, carbs_g, fats_g, created_at'
        )
        .eq('tenant_id', ctx.tenantId)
        .eq('member_id', ctx.memberId)
        .eq('log_date', logDate)
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('member_diet_plans')
        .select(
          'id, diet_type, target_calories, target_protein_g, target_carbs_g, target_fats_g, meals_json'
        )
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
        .from('food_catalog')
        .select(
          'id, name, diet_type, serving_label, serving_grams, calories, protein_g, carbs_g, fats_g, swap_group'
        )
        .or(`tenant_id.is.null,and(tenant_id.eq.${ctx.tenantId},created_by_member_id.eq.${ctx.memberId})`)
        .order('name', { ascending: true }),
    ]);

  if (error) return databaseError(error, 'Could not load nutrition logs.');

  const logRows = (logs ?? []) as Array<{
    calories?: number | null;
    protein_g?: number | null;
    carbs_g?: number | null;
    fats_g?: number | null;
  }>;

  const totals = { calories: 0, protein_g: 0, carbs_g: 0, fats_g: 0 };
  for (const row of logRows) {
    totals.calories = Math.round((totals.calories + Number(row.calories || 0)) * 10) / 10;
    totals.protein_g = Math.round((totals.protein_g + Number(row.protein_g || 0)) * 10) / 10;
    totals.carbs_g = Math.round((totals.carbs_g + Number(row.carbs_g || 0)) * 10) / 10;
    totals.fats_g = Math.round((totals.fats_g + Number(row.fats_g || 0)) * 10) / 10;
  }

  const targets = calculateNutritionTargets({
    weight_kg: Number(profile?.weight_kg ?? 70),
    height_cm: Number(profile?.height_cm ?? 170),
    age: Number(profile?.age ?? 25),
    gender: (profile?.gender ?? 'male') as Gender,
    activity_level: (profile?.activity_level ?? 'moderate') as ActivityLevel,
    goal: (profile?.goal ?? 'muscle_gain') as FitnessGoal,
  });

  const dbItems = ((dbCatalog ?? []) as Array<{
    id: string;
    name: string;
    diet_type: 'veg' | 'eggetarian' | 'non_veg';
    serving_label: string;
    serving_grams: number | null;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fats_g: number;
    swap_group: string | null;
  }>).map((f) => ({
    id: f.id,
    name: f.name,
    quantity_label: f.serving_label,
    serving_grams: f.serving_grams,
    calories: Number(f.calories),
    protein_g: Number(f.protein_g),
    carbs_g: Number(f.carbs_g),
    fats_g: Number(f.fats_g),
    category: f.diet_type === 'eggetarian' ? ('egg' as const) : f.diet_type,
    swap_group: f.swap_group,
  }));

  return NextResponse.json({
    ok: true,
    log_date: logDate,
    logs: logs ?? [],
    totals,
    diet_plan: dietPlan ?? null,
    targets,
    catalog: dbItems.length > 0 ? dbItems : INDIAN_FOOD_CATALOG,
  });
}

/**
 * POST /api/member/pro/nutrition
 * Logs a food item by food_id (DB catalog), catalog_id (fallback), or custom macros, with quantity scaling.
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

  const slotRaw = String(body.meal_slot ?? 'snack').trim().toLowerCase();
  const mealSlot = VALID_SLOTS.has(slotRaw) ? slotRaw : 'snack';
  const dateRaw = typeof body.log_date === 'string' ? body.log_date.trim() : '';
  const logDate = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
    ? dateRaw
    : new Date().toISOString().slice(0, 10);

  const foodId = isUuid(body.food_id) ? String(body.food_id) : '';
  const catalogId = typeof body.catalog_id === 'string' ? body.catalog_id.trim() : '';
  const multiplier = Math.min(10, Math.max(0.25, Number(body.quantity ?? body.multiplier ?? 1) || 1));

  let foodName: string;
  let quantityLabel: string | null;
  let calories: number;
  let proteinG: number;
  let carbsG: number;
  let fatsG: number;

  if (foodId || isUuid(catalogId)) {
    const targetId = foodId || catalogId;
    const { data: dbFood } = await supabaseAdmin
      .from('food_catalog')
      .select('name, serving_label, serving_grams, calories, protein_g, carbs_g, fats_g')
      .eq('id', targetId)
      .maybeSingle();
    if (!dbFood) return badRequest('Food item not found.');

    const customGrams = Number(body.grams);
    const scale =
      Number.isFinite(customGrams) && customGrams > 0 && Number(dbFood.serving_grams) > 0
        ? customGrams / Number(dbFood.serving_grams)
        : multiplier;

    foodName = dbFood.name;
    quantityLabel =
      Number.isFinite(customGrams) && customGrams > 0
        ? `${customGrams}g`
        : scale === 1
          ? dbFood.serving_label
          : `${scale}× ${dbFood.serving_label}`;
    calories = Math.round(Number(dbFood.calories) * scale * 10) / 10;
    proteinG = Math.round(Number(dbFood.protein_g) * scale * 10) / 10;
    carbsG = Math.round(Number(dbFood.carbs_g) * scale * 10) / 10;
    fatsG = Math.round(Number(dbFood.fats_g) * scale * 10) / 10;
  } else if (catalogId) {
    const item = INDIAN_FOOD_CATALOG.find((c) => c.id === catalogId);
    if (!item) return badRequest('Unknown catalog_id.');
    foodName = item.name;
    quantityLabel = multiplier === 1 ? item.quantity_label : `${multiplier}× ${item.quantity_label}`;
    calories = Math.round(item.calories * multiplier * 10) / 10;
    proteinG = Math.round(item.protein_g * multiplier * 10) / 10;
    carbsG = Math.round(item.carbs_g * multiplier * 10) / 10;
    fatsG = Math.round(item.fats_g * multiplier * 10) / 10;
  } else {
    foodName = String(body.food_name ?? '').trim().slice(0, 120);
    if (!foodName) return badRequest('food_name is required.');
    quantityLabel = body.quantity_label ? String(body.quantity_label).trim().slice(0, 60) : null;
    calories = Math.round(Number(body.calories ?? 0) * multiplier * 10) / 10;
    proteinG = Math.round(Number(body.protein_g ?? 0) * multiplier * 10) / 10;
    carbsG = Math.round(Number(body.carbs_g ?? 0) * multiplier * 10) / 10;
    fatsG = Math.round(Number(body.fats_g ?? 0) * multiplier * 10) / 10;
    if (!Number.isFinite(calories) || calories < 0 || !Number.isFinite(proteinG) || proteinG < 0) {
      return badRequest('calories and protein_g must be non-negative numbers.');
    }
  }

  const { data: inserted, error } = await supabaseAdmin
    .from('member_nutrition_logs')
    .insert({
      tenant_id: ctx.tenantId,
      member_id: ctx.memberId,
      log_date: logDate,
      meal_slot: mealSlot,
      food_name: foodName,
      quantity_label: quantityLabel,
      calories,
      protein_g: proteinG,
      carbs_g: Number.isFinite(carbsG) && carbsG >= 0 ? carbsG : 0,
      fats_g: Number.isFinite(fatsG) && fatsG >= 0 ? fatsG : 0,
    })
    .select(
      'id, log_date, meal_slot, food_name, quantity_label, calories, protein_g, carbs_g, fats_g, created_at'
    )
    .single();

  if (error) return databaseError(error, 'Could not log food.');
  return NextResponse.json({ ok: true, log: inserted });
}

/**
 * PATCH /api/member/pro/nutrition
 * Edits a food log entry (quantity scaling, meal_slot, or explicit macro values).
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

  if (!isUuid(body.id)) return badRequest('id must be a valid UUID.');

  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('member_nutrition_logs')
    .select('*')
    .eq('id', body.id)
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .maybeSingle();

  if (fetchErr) return databaseError(fetchErr, 'Could not find nutrition log.');
  if (!existing) return NextResponse.json({ ok: false, error: 'Log not found.' }, { status: 404 });

  const patch: Record<string, unknown> = {};
  if (body.meal_slot !== undefined) {
    const slot = String(body.meal_slot).trim().toLowerCase();
    if (VALID_SLOTS.has(slot)) patch.meal_slot = slot;
  }
  if (body.quantity_label !== undefined) {
    patch.quantity_label = body.quantity_label ? String(body.quantity_label).trim().slice(0, 60) : null;
  }

  const scale = Number(body.scale_factor);
  if (Number.isFinite(scale) && scale > 0 && scale <= 10) {
    patch.calories = Math.round(Number(existing.calories || 0) * scale * 10) / 10;
    patch.protein_g = Math.round(Number(existing.protein_g || 0) * scale * 10) / 10;
    patch.carbs_g = Math.round(Number(existing.carbs_g || 0) * scale * 10) / 10;
    patch.fats_g = Math.round(Number(existing.fats_g || 0) * scale * 10) / 10;
  } else {
    if (body.calories !== undefined) patch.calories = Math.max(0, Number(body.calories) || 0);
    if (body.protein_g !== undefined) patch.protein_g = Math.max(0, Number(body.protein_g) || 0);
    if (body.carbs_g !== undefined) patch.carbs_g = Math.max(0, Number(body.carbs_g) || 0);
    if (body.fats_g !== undefined) patch.fats_g = Math.max(0, Number(body.fats_g) || 0);
  }

  const { data: updated, error: updErr } = await supabaseAdmin
    .from('member_nutrition_logs')
    .update(patch)
    .eq('id', body.id)
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .select(
      'id, log_date, meal_slot, food_name, quantity_label, calories, protein_g, carbs_g, fats_g, created_at'
    )
    .single();

  if (updErr) return databaseError(updErr, 'Could not update nutrition log.');
  return NextResponse.json({ ok: true, log: updated });
}

/**
 * DELETE /api/member/pro/nutrition?id=<uuid>
 */
export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const ctx = await resolveMemberContext(
    request,
    url.searchParams.get('tenant_id'),
    url.searchParams.get('member_id')
  );
  if (!ctx.ok) return ctx.response;

  const gate = await requireActiveMemberPro(ctx.tenantId, ctx.memberId);
  if (!gate.ok) return gate.response;

  const id = url.searchParams.get('id');
  if (!isUuid(id)) return badRequest('id must be a valid UUID.');

  const { error } = await supabaseAdmin
    .from('member_nutrition_logs')
    .delete()
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId);

  if (error) return databaseError(error, 'Could not delete nutrition log.');
  return NextResponse.json({ ok: true });
}

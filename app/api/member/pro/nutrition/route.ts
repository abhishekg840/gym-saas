import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import {
  INDIAN_FOOD_CATALOG,
  requireActiveMemberPro,
  resolveMemberContext,
} from '@/lib/member-pro';

const VALID_SLOTS = new Set(['breakfast', 'lunch', 'snack', 'dinner']);

/**
 * GET /api/member/pro/nutrition?date=YYYY-MM-DD
 * Returns daily food logs, macro totals, active diet targets, and the Indian food catalog.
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

  const [{ data: logs, error }, { data: dietPlan }] = await Promise.all([
    supabaseAdmin
      .from('member_nutrition_logs')
      .select('id, log_date, meal_slot, food_name, quantity_label, calories, protein_g, carbs_g, fats_g, created_at')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('log_date', logDate)
      .order('created_at', { ascending: false }),
    supabaseAdmin
      .from('member_diet_plans')
      .select('id, diet_type, target_calories, target_protein_g, target_carbs_g, target_fats_g, meals_json')
      .eq('tenant_id', ctx.tenantId)
      .eq('member_id', ctx.memberId)
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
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

  return NextResponse.json({
    ok: true,
    log_date: logDate,
    logs: logs ?? [],
    totals,
    diet_plan: dietPlan ?? null,
    catalog: INDIAN_FOOD_CATALOG,
  });
}

/**
 * POST /api/member/pro/nutrition
 * Logs a food item either by catalog_id or custom macros.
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

  const catalogId = typeof body.catalog_id === 'string' ? body.catalog_id.trim() : '';
  const multiplier = Math.min(10, Math.max(0.25, Number(body.multiplier ?? 1) || 1));

  let foodName: string;
  let quantityLabel: string | null;
  let calories: number;
  let proteinG: number;
  let carbsG: number;
  let fatsG: number;

  if (catalogId) {
    const item = INDIAN_FOOD_CATALOG.find((c) => c.id === catalogId);
    if (!item) return badRequest('Unknown catalog_id.');
    foodName = item.name;
    quantityLabel = multiplier === 1 ? item.quantity_label : `${multiplier}x ${item.quantity_label}`;
    calories = Math.round(item.calories * multiplier * 10) / 10;
    proteinG = Math.round(item.protein_g * multiplier * 10) / 10;
    carbsG = Math.round(item.carbs_g * multiplier * 10) / 10;
    fatsG = Math.round(item.fats_g * multiplier * 10) / 10;
  } else {
    foodName = String(body.food_name ?? '').trim().slice(0, 120);
    if (!foodName) return badRequest('food_name is required.');
    quantityLabel = body.quantity_label ? String(body.quantity_label).trim().slice(0, 60) : null;
    calories = Number(body.calories ?? 0);
    proteinG = Number(body.protein_g ?? 0);
    carbsG = Number(body.carbs_g ?? 0);
    fatsG = Number(body.fats_g ?? 0);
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
    .select('id, log_date, meal_slot, food_name, quantity_label, calories, protein_g, carbs_g, fats_g, created_at')
    .single();

  if (error) return databaseError(error, 'Could not log food.');
  return NextResponse.json({ ok: true, log: inserted });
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

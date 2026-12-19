import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext, type DietType } from '@/lib/member-pro';

/**
 * GET /api/member/pro/foods?diet_type=veg|eggetarian|non_veg&q=...&swap_group=...
 * Searches global food_catalog + this member's custom foods.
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

  const dietType = url.searchParams.get('diet_type')?.trim().toLowerCase();
  const q = url.searchParams.get('q')?.trim().toLowerCase() ?? '';
  const swapGroup = url.searchParams.get('swap_group')?.trim().toLowerCase() ?? '';

  let query = supabaseAdmin
    .from('food_catalog')
    .select('id, name, diet_type, serving_label, serving_grams, calories, protein_g, carbs_g, fats_g, budget_tier, meal_tags, swap_group')
    .or(`tenant_id.is.null,and(tenant_id.eq.${ctx.tenantId},created_by_member_id.eq.${ctx.memberId})`)
    .order('name', { ascending: true });

  if (swapGroup) {
    query = query.eq('swap_group', swapGroup);
  }

  const { data, error } = await query;
  if (error) return databaseError(error, 'Could not search foods.');

  const rows = (data ?? []) as Array<{
    id: string;
    name: string;
    diet_type: DietType;
    serving_label: string;
    serving_grams: number | null;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fats_g: number;
    budget_tier: string;
    meal_tags: string[];
    swap_group: string | null;
  }>;

  const filtered = rows.filter((f) => {
    if (dietType === 'veg' && f.diet_type !== 'veg') return false;
    if (dietType === 'eggetarian' && f.diet_type === 'non_veg') return false;
    if (q && !f.name.toLowerCase().includes(q)) return false;
    return true;
  });

  return NextResponse.json({ ok: true, foods: filtered });
}

/**
 * POST /api/member/pro/foods
 * Creates a custom food entry scoped to (tenant_id, created_by_member_id) with full macros.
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

  const name = String(body.name ?? '').trim().slice(0, 100);
  const servingLabel = String(body.serving_label ?? '').trim().slice(0, 60);
  const servingGrams = Number(body.serving_grams ?? 100);
  const calories = Number(body.calories);
  const proteinG = Number(body.protein_g);
  const carbsG = Number(body.carbs_g ?? 0);
  const fatsG = Number(body.fats_g ?? 0);
  const dietRaw = String(body.diet_type ?? 'veg').trim().toLowerCase();

  if (!name) return badRequest('name is required.');
  if (!servingLabel) return badRequest('serving_label is required.');
  if (!Number.isFinite(calories) || calories < 0) return badRequest('calories must be >= 0.');
  if (!Number.isFinite(proteinG) || proteinG < 0) return badRequest('protein_g must be >= 0.');
  if (!Number.isFinite(carbsG) || carbsG < 0) return badRequest('carbs_g must be >= 0.');
  if (!Number.isFinite(fatsG) || fatsG < 0) return badRequest('fats_g must be >= 0.');
  if (dietRaw !== 'veg' && dietRaw !== 'eggetarian' && dietRaw !== 'non_veg') {
    return badRequest("diet_type must be 'veg', 'eggetarian', or 'non_veg'.");
  }

  const { data: created, error } = await supabaseAdmin
    .from('food_catalog')
    .insert({
      tenant_id: ctx.tenantId,
      created_by_member_id: ctx.memberId,
      name,
      diet_type: dietRaw,
      serving_label: servingLabel,
      serving_grams: Number.isFinite(servingGrams) && servingGrams > 0 ? servingGrams : null,
      calories,
      protein_g: proteinG,
      carbs_g: carbsG,
      fats_g: fatsG,
      budget_tier: 'mid',
      meal_tags: ['snack', 'lunch', 'dinner'],
      swap_group: body.swap_group ? String(body.swap_group).trim() : null,
    })
    .select('*')
    .single();

  if (error) return databaseError(error, 'Could not create custom food.');
  return NextResponse.json({ ok: true, food: created });
}

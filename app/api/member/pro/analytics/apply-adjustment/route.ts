import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { requireActiveMemberPro, resolveMemberContext } from '@/lib/member-pro';

/**
 * POST /api/member/pro/analytics/apply-adjustment
 * Explicitly accepts a calorie adjustment recommendation (-300..+300 kcal),
 * keeping protein steady and recalculating carbs & fats.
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

  const deltaKcal = Number.parseInt(String(body.delta_kcal ?? '0'), 10);
  if (!Number.isInteger(deltaKcal) || deltaKcal === 0 || deltaKcal < -300 || deltaKcal > 300) {
    return badRequest('delta_kcal must be a non-zero integer between -300 and 300.');
  }

  const { data: profile, error: profErr } = await supabaseAdmin
    .from('member_fitness_profiles')
    .select('*')
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .maybeSingle();

  if (profErr) return databaseError(profErr, 'Could not load fitness profile.');
  if (!profile) {
    return NextResponse.json({ ok: false, error: 'Fitness profile not found.' }, { status: 404 });
  }

  const floor = profile.gender === 'female' ? 1200 : 1500;
  const currentCal = Number(profile.target_calories ?? 2200);
  const nextCalories = Math.max(floor, Math.round((currentCal + deltaKcal) / 10) * 10);

  const proteinG = Number(profile.target_protein_g ?? Math.round(Number(profile.weight_kg ?? 70) * 1.8));
  const fatsG = Math.max(35, Math.round((nextCalories * 0.25) / 9));
  const carbsG = Math.max(50, Math.round((nextCalories - proteinG * 4 - fatsG * 9) / 4));

  const { error: updErr } = await supabaseAdmin
    .from('member_fitness_profiles')
    .update({
      target_calories: nextCalories,
      target_protein_g: proteinG,
      target_carbs_g: carbsG,
      target_fats_g: fatsG,
      updated_at: new Date().toISOString(),
    })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId);

  if (updErr) return databaseError(updErr, 'Could not apply calorie adjustment.');

  // Keep active diet plan targets in sync if present
  await supabaseAdmin
    .from('member_diet_plans')
    .update({
      target_calories: nextCalories,
      target_protein_g: proteinG,
      target_carbs_g: carbsG,
      target_fats_g: fatsG,
    })
    .eq('tenant_id', ctx.tenantId)
    .eq('member_id', ctx.memberId)
    .eq('is_active', true);

  return NextResponse.json({
    ok: true,
    target_calories: nextCalories,
    target_protein_g: proteinG,
    target_carbs_g: carbsG,
    target_fats_g: fatsG,
  });
}

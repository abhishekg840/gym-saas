import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { assertTenantScope, requireSession } from '@/lib/auth-session';
import { isUuid } from '@/lib/session';

export const MEMBER_PRO_PRICE_INR = 49;
export const MEMBER_PRO_PLAN_CODE = 'pro_49';

export async function resolveMemberContext(
  request: Request,
  requestedTenantId?: unknown,
  requestedMemberId?: unknown
): Promise<
  | { ok: true; tenantId: string; memberId: string }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth;

  const scope = assertTenantScope(auth.session, requestedTenantId);
  if (!scope.ok) return scope;

  let memberId = auth.session.userId;
  if (auth.session.role === 'member') {
    if (isUuid(requestedMemberId) && String(requestedMemberId) !== auth.session.userId) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'Forbidden: cannot access another member.' },
          { status: 403 }
        ),
      };
    }
  } else {
    if (!isUuid(requestedMemberId)) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'member_id must be a valid UUID.' },
          { status: 400 }
        ),
      };
    }
    memberId = String(requestedMemberId);
  }

  return { ok: true, tenantId: scope.tenantId, memberId };
}

export type MemberProState = 'active' | 'pending' | 'failed' | 'expired' | 'none';

export interface MemberProStatus {
  active: boolean;
  state: MemberProState;
  status: MemberProState;
  expires_at: string | null;
  days_remaining: number | null;
  price_inr: number;
}

export async function getMemberProStatus(
  tenantId: string,
  memberId: string
): Promise<MemberProStatus> {
  const nowIso = new Date().toISOString();

  // Precedence rule: an active subscription (expires_at > now()) ALWAYS overrides pending/failed/expired.
  const { data: activeSub } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .select('id, status, expires_at')
    .eq('tenant_id', tenantId)
    .eq('member_id', memberId)
    .eq('status', 'active')
    .gt('expires_at', nowIso)
    .order('expires_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (activeSub?.expires_at) {
    const ms = new Date(activeSub.expires_at).getTime() - Date.now();
    const daysRemaining = Math.max(0, Math.ceil(ms / 86_400_000));
    return {
      active: true,
      state: 'active',
      status: 'active',
      expires_at: activeSub.expires_at,
      days_remaining: daysRemaining,
      price_inr: MEMBER_PRO_PRICE_INR,
    };
  }

  const { data: latestSub } = await supabaseAdmin
    .from('member_pro_subscriptions')
    .select('id, status, expires_at')
    .eq('tenant_id', tenantId)
    .eq('member_id', memberId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latestSub?.status === 'pending') {
    return {
      active: false,
      state: 'pending',
      status: 'pending',
      expires_at: latestSub.expires_at ?? null,
      days_remaining: null,
      price_inr: MEMBER_PRO_PRICE_INR,
    };
  }

  if (latestSub?.status === 'cancelled') {
    return {
      active: false,
      state: 'failed',
      status: 'failed',
      expires_at: latestSub.expires_at ?? null,
      days_remaining: null,
      price_inr: MEMBER_PRO_PRICE_INR,
    };
  }

  const fallbackState: MemberProState = latestSub ? 'expired' : 'none';
  return {
    active: false,
    state: fallbackState,
    status: fallbackState,
    expires_at: latestSub?.expires_at ?? null,
    days_remaining: null,
    price_inr: MEMBER_PRO_PRICE_INR,
  };
}

export type ActiveProResult =
  | { ok: true; status: MemberProStatus }
  | { ok: false; response: NextResponse };

/**
 * Server-side entitlement gate for all Vyroniq Pro Member routes.
 * Returns HTTP 402 Payment Required when the member has no active Pro subscription.
 */
export async function requireActiveMemberPro(
  tenantId: string,
  memberId: string
): Promise<ActiveProResult> {
  const status = await getMemberProStatus(tenantId, memberId);
  if (!status.active) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          ok: false,
          code: 'PRO_REQUIRED',
          error: 'Vyroniq Pro Member (₹49/month) is required for this feature.',
          pro: status,
        },
        { status: 402 }
      ),
    };
  }
  return { ok: true, status };
}

export type DietType = 'veg' | 'eggetarian' | 'non_veg';

export interface IndianFoodItem {
  id: string;
  name: string;
  quantity_label: string;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fats_g: number;
  category: 'veg' | 'egg' | 'non_veg';
}

export const INDIAN_FOOD_CATALOG: IndianFoodItem[] = [
  { id: 'dahi_100', name: 'Dahi (Curd)', quantity_label: '100g', calories: 60, protein_g: 3.1, carbs_g: 4.7, fats_g: 3.0, category: 'veg' },
  { id: 'dahi_200', name: 'Dahi (Curd)', quantity_label: '200g', calories: 120, protein_g: 6.2, carbs_g: 9.4, fats_g: 6.0, category: 'veg' },
  { id: 'paneer_100', name: 'Paneer', quantity_label: '100g', calories: 265, protein_g: 18.0, carbs_g: 2.5, fats_g: 20.0, category: 'veg' },
  { id: 'soya_50', name: 'Soya Chunks (dry)', quantity_label: '50g', calories: 173, protein_g: 26.0, carbs_g: 16.5, fats_g: 0.3, category: 'veg' },
  { id: 'dal_katori', name: 'Moong / Toor Dal', quantity_label: '1 katori (150g)', calories: 145, protein_g: 8.5, carbs_g: 22.0, fats_g: 2.2, category: 'veg' },
  { id: 'roti_1', name: 'Whole Wheat Roti', quantity_label: '1 roti (35g)', calories: 105, protein_g: 3.2, carbs_g: 20.0, fats_g: 1.0, category: 'veg' },
  { id: 'rice_150', name: 'Cooked Rice', quantity_label: '1 katori (150g)', calories: 195, protein_g: 4.0, carbs_g: 42.0, fats_g: 0.4, category: 'veg' },
  { id: 'whey_1', name: 'Whey Protein', quantity_label: '1 scoop (30g)', calories: 120, protein_g: 24.0, carbs_g: 3.0, fats_g: 1.5, category: 'veg' },
  { id: 'oats_50', name: 'Rolled Oats', quantity_label: '50g', calories: 190, protein_g: 6.5, carbs_g: 33.0, fats_g: 3.5, category: 'veg' },
  { id: 'banana_1', name: 'Banana', quantity_label: '1 medium', calories: 105, protein_g: 1.3, carbs_g: 27.0, fats_g: 0.4, category: 'veg' },
  { id: 'pb_16', name: 'Peanut Butter', quantity_label: '1 tbsp (16g)', calories: 95, protein_g: 4.0, carbs_g: 3.2, fats_g: 8.0, category: 'veg' },
  { id: 'boiled_egg_1', name: 'Boiled Whole Egg', quantity_label: '1 egg', calories: 72, protein_g: 6.3, carbs_g: 0.4, fats_g: 5.0, category: 'egg' },
  { id: 'egg_white_1', name: 'Boiled Egg White', quantity_label: '1 egg white', calories: 17, protein_g: 3.6, carbs_g: 0.2, fats_g: 0.1, category: 'egg' },
  { id: 'chicken_100', name: 'Chicken Breast (cooked)', quantity_label: '100g', calories: 165, protein_g: 31.0, carbs_g: 0.0, fats_g: 3.6, category: 'non_veg' },
];

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { badRequest, databaseError, readJsonBody } from '@/lib/sqlstate';
import { authorizeTenant } from '@/lib/auth-session';

/**
 * /api/plans — tenant-scoped membership plan packages.
 *
 *   GET    ?tenant_id=...
 *   POST   { tenant_id?, name, duration_days, price, description? }
 *   DELETE ?id=...&tenant_id=...
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeTenant(
    request,
    [url.searchParams.get('tenant_id')],
    ['owner', 'receptionist', 'member', 'super_admin']
  );
  if (!auth.ok) return auth.response;

  const { data, error } = await supabaseAdmin
    .from('plans')
    .select('id, tenant_id, name, duration_days, price, description')
    .or(`tenant_id.eq.${auth.tenantId},tenant_id.is.null`)
    .order('duration_days', { ascending: true });

  if (error) return databaseError(error, 'Could not load membership plans.');
  return NextResponse.json({ ok: true, plans: data ?? [] });
}

export async function POST(request: Request) {
  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;
  const body = parsed.body;

  const auth = await authorizeTenant(request, [body.tenant_id, body.tenantId], ['owner', 'super_admin']);
  if (!auth.ok) return auth.response;

  const name = String(body.name ?? '').trim();
  const durationDays = Number.parseInt(String(body.duration_days ?? '30'), 10);
  const price = Number(body.price ?? 0);
  const description = String(body.description ?? '').trim();

  if (!name) return badRequest('Plan name is required.');
  if (!Number.isInteger(durationDays) || durationDays <= 0) {
    return badRequest('Duration days must be a positive integer.');
  }
  if (!Number.isFinite(price) || price < 0) {
    return badRequest('Price must be zero or greater.');
  }

  const { data, error } = await supabaseAdmin
    .from('plans')
    .insert([
      {
        tenant_id: auth.tenantId,
        name,
        duration_days: durationDays,
        price,
        description,
      },
    ])
    .select('id, tenant_id, name, duration_days, price, description')
    .single();

  if (error) return databaseError(error, 'Could not create plan.');
  return NextResponse.json({ ok: true, plan: data }, { status: 201 });
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id');
  const auth = await authorizeTenant(
    request,
    [url.searchParams.get('tenant_id')],
    ['owner', 'super_admin']
  );
  if (!auth.ok) return auth.response;

  if (!isUuid(id)) return badRequest('Plan id must be a valid UUID.');

  const { error } = await supabaseAdmin
    .from('plans')
    .delete()
    .eq('id', id)
    .eq('tenant_id', auth.tenantId);

  if (error) return databaseError(error, 'Could not delete plan.');
  return NextResponse.json({ ok: true, deleted: id });
}

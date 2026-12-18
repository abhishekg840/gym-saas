import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { requireSession } from '@/lib/auth-session';
import { badRequest, databaseError } from '@/lib/sqlstate';

/**
 * GET /api/invoices/[id] — verified single receipt lookup.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireSession(request, ['owner', 'receptionist', 'member', 'super_admin']);
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isUuid(id)) return badRequest('Invoice ID must be a valid UUID.');

  const { data, error } = await supabaseAdmin
    .from('invoices')
    .select(
      `
      id,
      tenant_id,
      member_id,
      invoice_number,
      amount,
      payment_method,
      status,
      issued_at,
      members (
        full_name,
        phone,
        email,
        membership_end,
        tenant_id,
        plans (
          name
        )
      )
    `
    )
    .eq('id', id)
    .maybeSingle();

  if (error) return databaseError(error, 'Could not load receipt.');
  if (!data) {
    return NextResponse.json({ ok: false, error: 'Receipt not found.' }, { status: 404 });
  }

  const invoiceTenantId =
    (typeof data.tenant_id === 'string' ? data.tenant_id : null) ??
    ((data.members as { tenant_id?: string | null } | null)?.tenant_id ?? null);

  if (auth.session.role === 'member') {
    if (data.member_id !== auth.session.userId) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: cannot view another member receipt.' },
        { status: 403 }
      );
    }
  } else if (auth.session.role !== 'super_admin') {
    if (!auth.session.tenantId || invoiceTenantId !== auth.session.tenantId) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: receipt belongs to another gym.' },
        { status: 403 }
      );
    }
  }

  let tenantInfo: { name?: string | null; phone?: string | null; logo_url?: string | null } | null = null;
  if (isUuid(invoiceTenantId)) {
    const { data: tRow } = await supabaseAdmin
      .from('tenants')
      .select('name, phone, logo_url')
      .eq('id', invoiceTenantId)
      .maybeSingle();
    tenantInfo = tRow ?? null;
  }

  return NextResponse.json({
    ok: true,
    invoice: {
      ...data,
      tenant: tenantInfo,
    },
  });
}

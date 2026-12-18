import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { badRequest } from '@/lib/sqlstate';

/**
 * GET /api/public/gym?slug=...
 * Public white-label portal branding lookup (non-sensitive display fields only).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const slug = String(url.searchParams.get('slug') ?? '').trim().toLowerCase();
  if (!slug) return badRequest('slug is required.');

  const { data } = await supabaseAdmin
    .from('tenants')
    .select('id, name, slug, brand_color, logo_url')
    .eq('slug', slug)
    .maybeSingle();

  if (!data) {
    return NextResponse.json({ ok: true, gym: null });
  }

  return NextResponse.json({
    ok: true,
    gym: {
      id: data.id,
      name: data.name,
      slug: data.slug,
      primary_color: data.brand_color ?? '#10b981',
      logo_url: data.logo_url ?? null,
    },
  });
}

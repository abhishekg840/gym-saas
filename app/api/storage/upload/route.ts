import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { requireSession } from '@/lib/auth-session';

const ALLOWED_BUCKETS = new Set(['product-images', 'avatars', 'gym-logos']);
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function sanitizeSubpath(raw: string): string | null {
  const normalized = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) return null;
  if (!/^[a-zA-Z0-9._/-]+$/.test(normalized)) return null;
  return normalized;
}

/**
 * POST /api/storage/upload — server-verified tenant-scoped Storage upload.
 *
 * Enforces:
 *   1. Valid `vyroniq_session` cookie (401 if unauthenticated).
 *   2. Exact `tenant_<tenant_id>/...` path prefix matching the verified session's
 *      `tenantId` (403 if attempting to write into another tenant's prefix).
 *   3. Bucket, MIME type, and 5 MB size validation.
 */
export async function POST(request: Request) {
  const auth = await requireSession(request, ['member', 'owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid multipart form payload.' }, { status: 400 });
  }

  const bucket = String(formData.get('bucket') ?? '').trim();
  const rawPath = String(formData.get('path') ?? '').trim();
  const file = formData.get('file');

  if (!ALLOWED_BUCKETS.has(bucket)) {
    return NextResponse.json({ ok: false, error: 'Unsupported storage bucket.' }, { status: 400 });
  }

  // Members may only upload to `avatars`.
  if (auth.session.role === 'member' && bucket !== 'avatars') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: members may only upload avatars.' },
      { status: 403 }
    );
  }

  const cleanPath = sanitizeSubpath(rawPath);
  if (!cleanPath) {
    return NextResponse.json({ ok: false, error: 'Invalid storage path.' }, { status: 400 });
  }

  // Resolve owning tenant from verified session.
  let tenantId = auth.session.tenantId;
  if (auth.session.role === 'super_admin') {
    const requestedTenant = String(formData.get('tenant_id') ?? '').trim();
    if (isUuid(requestedTenant)) tenantId = requestedTenant;
  }

  if (!tenantId || !isUuid(tenantId)) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: session has no valid tenant scope.' },
      { status: 403 }
    );
  }

  const expectedPrefix = `tenant_${tenantId}/`;
  if (!cleanPath.startsWith(expectedPrefix)) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cross-tenant storage write denied.' },
      { status: 403 }
    );
  }

  // Members may only write under their own memberId subfolder: tenant_<tid>/<memberId>/...
  if (auth.session.role === 'member') {
    const rest = cleanPath.slice(expectedPrefix.length);
    if (!rest.startsWith(`${auth.session.userId}/`)) {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: cannot overwrite another member avatar.' },
        { status: 403 }
      );
    }
  }

  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'file is required.' }, { status: 400 });
  }

  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    return NextResponse.json({ ok: false, error: 'Unsupported image MIME type.' }, { status: 400 });
  }

  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ ok: false, error: 'File must be between 1 byte and 5 MB.' }, { status: 400 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const { error } = await supabaseAdmin.storage.from(bucket).upload(cleanPath, bytes, {
    upsert: true,
    cacheControl: '31536000',
    contentType: file.type,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  const { data } = supabaseAdmin.storage.from(bucket).getPublicUrl(cleanPath);
  return NextResponse.json({ ok: true, path: cleanPath, url: data?.publicUrl ?? null });
}

/**
 * DELETE /api/storage/upload — server-verified tenant-scoped object removal.
 */
export async function DELETE(request: Request) {
  const auth = await requireSession(request, ['owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const bucket = String(body.bucket ?? '').trim();
  const cleanPath = sanitizeSubpath(String(body.path ?? '').trim());
  if (!ALLOWED_BUCKETS.has(bucket) || !cleanPath) {
    return NextResponse.json({ ok: false, error: 'Valid bucket and path are required.' }, { status: 400 });
  }

  let tenantId = auth.session.tenantId;
  if (auth.session.role === 'super_admin' && isUuid(body.tenant_id)) {
    tenantId = String(body.tenant_id);
  }
  if (!tenantId || !isUuid(tenantId)) {
    return NextResponse.json({ ok: false, error: 'Forbidden: missing tenant scope.' }, { status: 403 });
  }

  if (!cleanPath.startsWith(`tenant_${tenantId}/`)) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cross-tenant storage delete denied.' },
      { status: 403 }
    );
  }

  const { error } = await supabaseAdmin.storage.from(bucket).remove([cleanPath]);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, deleted: cleanPath });
}

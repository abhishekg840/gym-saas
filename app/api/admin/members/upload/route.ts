import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { isUuid } from '@/lib/session';
import { assertTenantScope, requireSession } from '@/lib/auth-session';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const PRIVATE_KYC_BUCKET = 'member-kyc';
const PUBLIC_AVATAR_BUCKET = 'avatars';

function sanitizeSegment(raw: string): string | null {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || null;
}

function extFromMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  return 'jpg';
}

/**
 * GET /api/admin/members/upload?path=tenant_<id>/kyc/...&tenant_id=...
 * Generates a short-lived signed URL (120s) for viewing private Aadhaar KYC photos.
 */
export async function GET(request: Request) {
  const auth = await requireSession(request, ['owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const scope = assertTenantScope(auth.session, url.searchParams.get('tenant_id'));
  if (!scope.ok) return scope.response;
  const tenantId = scope.tenantId;

  const rawPath = String(url.searchParams.get('path') ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rawPath || rawPath.includes('..') || !/^[a-zA-Z0-9._/-]+$/.test(rawPath)) {
    return NextResponse.json({ ok: false, error: 'Invalid KYC path.' }, { status: 400 });
  }

  const expectedPrefix = `tenant_${tenantId}/kyc/`;
  if (!rawPath.startsWith(expectedPrefix)) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: cross-tenant KYC access denied.' },
      { status: 403 }
    );
  }

  const { data, error } = await supabaseAdmin.storage
    .from(PRIVATE_KYC_BUCKET)
    .createSignedUrl(rawPath, 120);

  if (error || !data?.signedUrl) {
    return NextResponse.json(
      { ok: false, error: error?.message ?? 'Could not sign KYC preview URL.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, signed_url: data.signedUrl });
}

/**
 * POST /api/admin/members/upload
 * Multipart fields:
 *   - file: image File (max 5 MB)
 *   - kind: 'photo' | 'aadhaar'
 *   - member_id?: UUID (optional; generates a UUID folder if omitted)
 *   - tenant_id?: UUID (required only for super_admin)
 */
export async function POST(request: Request) {
  const auth = await requireSession(request, ['owner', 'receptionist', 'super_admin']);
  if (!auth.ok) return auth.response;

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid multipart form payload.' }, { status: 400 });
  }

  const scope = assertTenantScope(auth.session, formData.get('tenant_id'));
  if (!scope.ok) return scope.response;
  const tenantId = scope.tenantId;

  const kind = String(formData.get('kind') ?? 'photo').trim().toLowerCase();
  if (kind !== 'photo' && kind !== 'aadhaar') {
    return NextResponse.json({ ok: false, error: 'kind must be photo or aadhaar.' }, { status: 400 });
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'file is required.' }, { status: 400 });
  }
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    return NextResponse.json(
      { ok: false, error: 'Use JPEG, PNG, WebP, or AVIF image format.' },
      { status: 400 }
    );
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'Image must be between 1 byte and 5 MB.' },
      { status: 400 }
    );
  }

  const rawMemberId = String(formData.get('member_id') ?? '').trim();
  const folderId = isUuid(rawMemberId)
    ? rawMemberId
    : sanitizeSegment(rawMemberId) ?? crypto.randomUUID();
  const ext = extFromMime(file.type);
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (kind === 'aadhaar') {
    const objectPath = `tenant_${tenantId}/kyc/${folderId}/aadhaar-${Date.now()}.${ext}`;
    const { error } = await supabaseAdmin.storage
      .from(PRIVATE_KYC_BUCKET)
      .upload(objectPath, bytes, {
        upsert: true,
        cacheControl: '3600',
        contentType: file.type,
      });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    const { data: signed } = await supabaseAdmin.storage
      .from(PRIVATE_KYC_BUCKET)
      .createSignedUrl(objectPath, 120);

    return NextResponse.json({
      ok: true,
      kind: 'aadhaar',
      path: objectPath,
      signed_url: signed?.signedUrl ?? null,
    });
  }

  const objectPath = `tenant_${tenantId}/members/${folderId}/photo-${Date.now()}.${ext}`;
  const { error } = await supabaseAdmin.storage
    .from(PUBLIC_AVATAR_BUCKET)
    .upload(objectPath, bytes, {
      upsert: true,
      cacheControl: '31536000',
      contentType: file.type,
    });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  const { data: pub } = supabaseAdmin.storage
    .from(PUBLIC_AVATAR_BUCKET)
    .getPublicUrl(objectPath);

  return NextResponse.json({
    ok: true,
    kind: 'photo',
    path: objectPath,
    url: pub?.publicUrl ?? null,
  });
}

import { isUuid } from '@/lib/session';

/**
 * Media helpers for Supabase Storage (Phase 7).
 *
 * Both buckets are created by 0007_phase7_media_identity.sql and are public-read:
 * a photo URL is pasted straight into an <img> by the till, the member app and
 * printed receipts, so signing every read is not worth the plumbing. Writes are
 * admitted to any signed-in visitor of the app, exactly like the rest of the
 * schema that talks to Postgres with the anon key.
 */

export const PRODUCT_IMAGE_BUCKET = 'product-images';
export const AVATAR_BUCKET = 'avatars';

/** Keep in sync with `allowed_mime_types` on the buckets in the migration. */
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
const TYPE_LIST = 'JPEG, PNG, WebP, AVIF or GIF';

export const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
/** Raised from 2 MB to 5 MB by migration 0010 — modern phone photos are bigger. */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

/** null = fine to upload, otherwise the message to show the person. */
export function validateImageFile(file: File, maxBytes: number): string | null {
  if (!IMAGE_TYPES.includes(file.type)) {
    return `Pick a ${TYPE_LIST} photo.`;
  }
  if (file.size > maxBytes) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    const cap = Math.round(maxBytes / (1024 * 1024));
    return `That photo is ${mb} MB — keep it under ${cap} MB.`;
  }
  return null;
}

/** A stable, URL-safe tail for a storage path. Never returns an empty string. */
export function imageFileName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'photo';
}

/** Turns raw storage errors into something a gym manager can act on. */
function friendlyUploadError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('bucket not found')) {
    return 'Image storage is not set up yet — run the 0007 migration in Supabase.';
  }
  if (lower.includes('exceeded') || lower.includes('size')) {
    return 'That photo is too large. Try a smaller image.';
  }
  if (lower.includes('mime') || lower.includes('format')) {
    return `That file type is not allowed — use ${TYPE_LIST}.`;
  }
  return 'Could not upload that photo. Please try again.';
}

/**
 * Uploads `file` to `bucket` at `path` and answers with the public URL that the
 * catalogue/profile UIs store. `upsert` is on so retrying the same path replaces
 * the file instead of failing on a duplicate.
 */
export async function uploadImage(
  bucket: string,
  path: string,
  file: File
): Promise<{ ok: boolean; url?: string; error?: string }> {
  const formData = new FormData();
  formData.append('bucket', bucket);
  formData.append('path', path);
  formData.append('file', file);

  try {
    const res = await fetch('/api/storage/upload', {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
    });
    const json = (await res.json()) as { ok?: boolean; url?: string; error?: string };
    if (!res.ok || !json.ok || !json.url) {
      return { ok: false, error: friendlyUploadError(json.error ?? 'Upload failed') };
    }
    return { ok: true, url: json.url };
  } catch {
    return { ok: false, error: 'Could not upload that photo. Please try again.' };
  }
}

/** Reads the avatar for one identity. Missing row or failed read = null. */
export async function loadAvatar(userId: string | null | undefined): Promise<string | null> {
  if (!isUuid(userId)) return null;

  try {
    const res = await fetch(`/api/member/companion?member_id=${encodeURIComponent(userId)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const json = (await res.json()) as { ok?: boolean; avatar_url?: string | null };
    if (!res.ok || !json.ok) return null;
    return typeof json.avatar_url === 'string' && json.avatar_url ? json.avatar_url : null;
  } catch {
    return null;
  }
}

/**
 * Writes the avatar URL for one identity via verified server API.
 */
export async function saveAvatar(
  userId: string,
  _tenantId: string | null,
  avatarUrl: string
): Promise<{ ok: boolean; error?: string }> {
  if (!isUuid(userId)) {
    return { ok: false, error: 'Your session is stale — sign in again to update your photo.' };
  }

  const value = avatarUrl.trim();
  if (!/^https:\/\/\S+$/i.test(value) || value.length > 1000) {
    return { ok: false, error: 'That image link does not look right.' };
  }

  try {
    const res = await fetch('/api/member/companion', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'set_avatar',
        member_id: userId,
        avatar_url: value,
      }),
    });
    const json = (await res.json()) as { ok?: boolean };
    return res.ok && json.ok
      ? { ok: true }
      : { ok: false, error: 'Could not save your photo. Please try again.' };
  } catch {
    return { ok: false, error: 'Could not save your photo. Please try again.' };
  }
}

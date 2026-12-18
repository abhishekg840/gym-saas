import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { isUuid } from '@/lib/session';
import { MissingEnvError, requireEnv } from '@/lib/env';

/**
 * Server-verifiable stateless session using HMAC-SHA256 signed JWTs (HS256)
 * stored in an HttpOnly, Secure, SameSite=Lax cookie (`vyroniq_session`).
 *
 * Uses Web Crypto API (`crypto.subtle`) so verification works identically in
 * Node.js route handlers, Server Components, and Next.js proxy/middleware.
 */

if (typeof window !== 'undefined') {
  throw new Error('lib/auth-session.ts must only be imported on the server.');
}

export const SESSION_COOKIE_NAME = 'vyroniq_session';
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const SUPER_ADMIN_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export interface SessionClaims {
  userId: string;
  role: string;
  tenantId: string | null;
}

export interface VerifiedSession extends SessionClaims {
  sub: string;
  iat: number;
  exp: number;
}

function toBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64url');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(input, 'base64url'));
    }
    const base64 = input.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const binary = atob(base64 + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const keyBytes = new TextEncoder().encode(secret);
  return globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage]
  );
}

function getSigningSecret(): string | null {
  try {
    return requireEnv('AUTH_SECRET');
  } catch (err) {
    if (err instanceof MissingEnvError) return null;
    throw err;
  }
}

/**
 * Signs an HS256 JWT containing the verified `userId`, `role`, and `tenantId`.
 * Throws `MissingEnvError` if `AUTH_SECRET` is not configured.
 */
export async function signSessionToken(
  claims: SessionClaims,
  ttlSeconds = claims.role === 'super_admin'
    ? SUPER_ADMIN_SESSION_TTL_SECONDS
    : DEFAULT_SESSION_TTL_SECONDS
): Promise<string> {
  const secret = requireEnv('AUTH_SECRET');
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payloadObj: VerifiedSession = {
    sub: claims.userId,
    userId: claims.userId,
    role: claims.role,
    tenantId: isUuid(claims.tenantId) ? claims.tenantId : null,
    iat: now,
    exp: now + ttlSeconds,
  };
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
  const signingInput = `${header}.${payload}`;
  const key = await importHmacKey(secret, 'sign');
  const sigBuf = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

/**
 * Verifies the JWT signature and expiration. Fails closed (returns null) if
 * `AUTH_SECRET` is missing, the signature is invalid, or the token is expired.
 */
export async function verifySessionToken(
  token: string | undefined | null
): Promise<VerifiedSession | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const secret = getSigningSecret();
  if (!secret) return null;

  const sigBytes = fromBase64Url(sigB64);
  const headerBytes = fromBase64Url(headerB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !headerBytes || !payloadBytes) return null;

  try {
    const header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown };
    if (header.alg !== 'HS256') return null;

    const key = await importHmacKey(secret, 'verify');
    const valid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      new Uint8Array(sigBytes).buffer,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<VerifiedSession>;
    if (
      typeof payload.userId !== 'string' ||
      !payload.userId ||
      typeof payload.role !== 'string' ||
      !payload.role ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number'
    ) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);
    if (payload.exp <= now) return null;

    const tenantId =
      payload.tenantId === null || payload.tenantId === undefined
        ? null
        : isUuid(payload.tenantId)
          ? payload.tenantId
          : null;

    if (payload.tenantId !== null && payload.tenantId !== undefined && tenantId === null) {
      return null;
    }

    return {
      sub: payload.userId,
      userId: payload.userId,
      role: payload.role,
      tenantId,
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const rawVal = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

export async function getSessionFromRequest(request: Request): Promise<VerifiedSession | null> {
  const token = parseCookieValue(request.headers.get('cookie'), SESSION_COOKIE_NAME);
  return verifySessionToken(token);
}

export async function getServerSession(): Promise<VerifiedSession | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export async function attachSessionCookie(
  response: NextResponse,
  claims: SessionClaims,
  ttlSeconds?: number
): Promise<NextResponse> {
  const ttl =
    ttlSeconds ??
    (claims.role === 'super_admin'
      ? SUPER_ADMIN_SESSION_TTL_SECONDS
      : DEFAULT_SESSION_TTL_SECONDS);
  const token = await signSessionToken(claims, ttl);

  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ttl,
  });
  return response;
}

export function clearSessionCookie(response: NextResponse): NextResponse {
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  response.cookies.set('forgeos_tenant', '', {
    httpOnly: false,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
  return response;
}

/**
 * Route-handler authorization guard: verifies the HttpOnly session cookie and
 * optionally enforces an allowlist of roles. Returns 401 when unauthenticated
 * and 403 when the role is not permitted.
 */
export async function requireSession(
  request: Request,
  allowedRoles?: readonly string[]
): Promise<{ ok: true; session: VerifiedSession } | { ok: false; response: NextResponse }> {
  const session = await getSessionFromRequest(request);
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Authentication required.' },
        { status: 401 }
      ),
    };
  }

  if (allowedRoles && !allowedRoles.includes(session.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Forbidden: insufficient permissions.' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session };
}

/**
 * Enforces tenant isolation from the server-verified session. Non-super-admin
 * callers are strictly pinned to `session.tenantId`; supplying a different
 * `requestedTenantId` is rejected with 403 rather than silently honored.
 */
export function assertTenantScope(
  session: VerifiedSession,
  requestedTenantId?: unknown
): { ok: true; tenantId: string } | { ok: false; response: NextResponse } {
  const explicit =
    typeof requestedTenantId === 'string' && requestedTenantId.trim() !== ''
      ? requestedTenantId.trim()
      : null;

  if (session.role === 'super_admin') {
    const candidate = explicit ?? session.tenantId;
    if (!candidate || !isUuid(candidate)) {
      return {
        ok: false,
        response: NextResponse.json(
          { ok: false, error: 'A valid tenant_id UUID is required.' },
          { status: 400 }
        ),
      };
    }
    return { ok: true, tenantId: candidate };
  }

  if (!session.tenantId || !isUuid(session.tenantId)) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Session has no valid gym scope.' },
        { status: 403 }
      ),
    };
  }

  if (explicit !== null && explicit !== session.tenantId) {
    return {
      ok: false,
      response: NextResponse.json(
        { ok: false, error: 'Forbidden: cross-tenant access denied.' },
        { status: 403 }
      ),
    };
  }

  return { ok: true, tenantId: session.tenantId };
}

export const STAFF_ROLES = ['owner', 'receptionist', 'super_admin'] as const;

/**
 * Verifies the HttpOnly session cookie, checks role membership, and resolves
 * the tenant_id strictly from the verified session (rejecting cross-tenant
 * candidate IDs with 403).
 */
export async function authorizeTenant(
  request: Request,
  candidates: Array<unknown> = [],
  allowedRoles: readonly string[] = STAFF_ROLES
): Promise<
  | { ok: true; session: VerifiedSession; tenantId: string }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireSession(request, allowedRoles);
  if (!auth.ok) return auth;

  const explicit = candidates.find(
    (c): c is string => typeof c === 'string' && c.trim() !== ''
  );
  const scope = assertTenantScope(auth.session, explicit);
  if (!scope.ok) return scope;

  return { ok: true, session: auth.session, tenantId: scope.tenantId };
}

/**
 * Signs a short-lived dual-portal selection token so a user who holds both an
 * owner and a member account can complete portal selection without re-entering
 * their password and without letting anyone mint an arbitrary session.
 */
export async function signPortalToken(portals: {
  owner: SessionClaims;
  member: SessionClaims;
}): Promise<string> {
  const secret = requireEnv('AUTH_SECRET');
  const now = Math.floor(Date.now() / 1000);
  const header = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'PORTAL' })));
  const payload = toBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        owner: portals.owner,
        member: portals.member,
        iat: now,
        exp: now + 300, // 5 minutes
      })
    )
  );
  const signingInput = `${header}.${payload}`;
  const key = await importHmacKey(secret, 'sign');
  const sigBuf = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${toBase64Url(new Uint8Array(sigBuf))}`;
}

export async function verifyPortalToken(
  token: string | undefined | null
): Promise<{ owner: SessionClaims; member: SessionClaims } | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const secret = getSigningSecret();
  if (!secret) return null;

  const sigBytes = fromBase64Url(sigB64);
  const headerBytes = fromBase64Url(headerB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !headerBytes || !payloadBytes) return null;

  try {
    const header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown; typ?: unknown };
    if (header.alg !== 'HS256' || header.typ !== 'PORTAL') return null;

    const key = await importHmacKey(secret, 'verify');
    const valid = await globalThis.crypto.subtle.verify(
      'HMAC',
      key,
      new Uint8Array(sigBytes).buffer,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      owner?: SessionClaims;
      member?: SessionClaims;
      exp?: number;
    };
    if (!payload.owner || !payload.member || typeof payload.exp !== 'number') return null;
    if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return { owner: payload.owner, member: payload.member };
  } catch {
    return null;
  }
}

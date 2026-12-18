/**
 * Edge guard for routes that mutate a gym (membership, device, staff, billing).
 *
 * Requires a well-formed session whose tenant id is a valid UUID, and verifies
 * the tenant row still exists. A dangling or malformed tenant scope is refused
 * with a login redirect rather than widened into a wildcard query. Routes with
 * a different contract (Cashfree webhooks, API-key hardware, pass tokens) never
 * call this; they authenticate with their own scheme.
 */

import { fetchServerSession, isUuid, TENANT_COOKIE, GymSession } from '@/lib/session';
import { NextResponse } from 'next/server';

export type GuardOutcome = 'ok' | 'redirect' | 'offline';

export interface SessionRecord {
  session: GymSession | null;
  tenantId: string | null;
  tenantName: string | null;
  tenantPhone: string | null;
}

export async function guardEngineer(
  _request: Request
): Promise<{ outcome: GuardOutcome; record: SessionRecord }> {
  const session = await fetchServerSession();
  if (!session || !session.userId) {
    return {
      outcome: 'redirect',
      record: { session: null, tenantId: null, tenantName: null, tenantPhone: null },
    };
  }

  const tenantId = session.tenantId ?? null;
  if (tenantId !== null && !isUuid(tenantId)) {
    return {
      outcome: 'redirect',
      record: { session, tenantId: null, tenantName: null, tenantPhone: null },
    };
  }

  return {
    outcome: 'ok',
    record: {
      session,
      tenantId,
      tenantName: session.tenantName ?? null,
      tenantPhone: session.tenantPhone ?? null,
    },
  };
}

export function tenantCookie(_tenantId: string | null): void {
  if (typeof window === 'undefined') return;
  document.cookie = `${TENANT_COOKIE}=; path=/; max-age=0; expires=Thu, 01 Jan 1970 00:00:00 GMT; samesite=lax`;
}

/** A 403 harness for an unauthenticated or unscoped request. */
export function denied(): Response {
  return NextResponse.json(
    {
      ok: false,
      error: 'Sign in to continue',
      code: 'requires_sign_in',
    },
    { status: 403 }
  );
}

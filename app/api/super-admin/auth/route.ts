import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase';
import { attachSessionCookie } from '@/lib/auth-session';
import { MissingEnvError, requireEnv } from '@/lib/env';
import { badRequest, readJsonBody } from '@/lib/sqlstate';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * POST /api/super-admin/auth
 *
 * Verifies the server-only SUPER_ADMIN_PASSWORD (failing closed with 503 when
 * unset) and issues an HttpOnly, Secure, SameSite=Lax `vyroniq_session` cookie
 * with role `super_admin`.
 */
export async function POST(request: Request) {
  let configured: string;
  try {
    configured = requireEnv('SUPER_ADMIN_PASSWORD');
  } catch (err) {
    if (err instanceof MissingEnvError) {
      return NextResponse.json(
        { ok: false, error: 'Super admin authentication is not configured.' },
        { status: 503 }
      );
    }
    throw err;
  }

  const parsed = await readJsonBody(request);
  if ('response' in parsed) return parsed.response;

  const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
  if (!password) {
    return badRequest('Super admin password is required.', 401);
  }

  if (!timingSafeEqual(sha256(password), sha256(configured))) {
    return NextResponse.json(
      { ok: false, error: 'Invalid super admin password.' },
      { status: 401 }
    );
  }

  let superAdminId = '00000000-0000-0000-0000-000000000000';
  try {
    const { data } = await supabaseAdmin
      .from('gym_users')
      .select('id')
      .eq('role', 'super_admin')
      .limit(1)
      .maybeSingle();
    if (data?.id && typeof data.id === 'string') {
      superAdminId = data.id;
    }
  } catch {
    // Non-fatal: fallback platform super-admin UUID
  }

  try {
    const res = NextResponse.json({
      ok: true,
      session: {
        userId: superAdminId,
        role: 'super_admin',
        tenantId: null,
      },
    });
    return await attachSessionCookie(res, {
      userId: superAdminId,
      role: 'super_admin',
      tenantId: null,
    });
  } catch (err) {
    if (err instanceof MissingEnvError) {
      return NextResponse.json(
        { ok: false, error: 'Session signing is not configured on this server.' },
        { status: 503 }
      );
    }
    throw err;
  }
}

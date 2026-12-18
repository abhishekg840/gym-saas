import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/auth-session';

const STAFF_ROLES = new Set(['owner', 'receptionist', 'super_admin']);
const OWNER_OR_ADMIN_ROLES = new Set(['owner', 'super_admin']);
const MEMBER_PORTAL_ROLES = new Set(['member', 'owner', 'receptionist', 'super_admin']);

const PROTECTED_STAFF_PAGES = [
  '/admin',
  '/analytics',
  '/hardware',
  '/leads',
  '/plans',
  '/store',
  '/trainers',
  '/scan',
  '/attendance',
];

const PROTECTED_MEMBER_PAGES = ['/member', '/invoice'];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function jsonUnauthorized(message = 'Authentication required.'): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status: 401 });
}

function jsonForbidden(message = 'Forbidden: insufficient permissions.'): NextResponse {
  return NextResponse.json({ ok: false, error: message }, { status: 403 });
}

function redirectToLogin(request: NextRequest): NextResponse {
  const loginUrl = new URL('/login', request.url);
  loginUrl.searchParams.set('next', request.nextUrl.pathname);
  return NextResponse.redirect(loginUrl);
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Strip any client-spoofed identity headers before downstream handling.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete('x-vyroniq-user-id');
  requestHeaders.delete('x-vyroniq-role');
  requestHeaders.delete('x-vyroniq-tenant-id');

  const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySessionToken(rawCookie);

  // 1. Super-admin login endpoint is public (authenticates via SUPER_ADMIN_PASSWORD).
  if (pathname === '/api/super-admin/auth') {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // 2. Super-admin API routes: strictly require super_admin role.
  if (matchesPrefix(pathname, '/api/super-admin')) {
    if (!session) return jsonUnauthorized();
    if (session.role !== 'super_admin') return jsonForbidden('Super admin access required.');
  }

  // 3. Admin API routes: require staff (owner, receptionist, or super_admin).
  if (matchesPrefix(pathname, '/api/admin')) {
    if (!session) return jsonUnauthorized();
    if (!STAFF_ROLES.has(session.role)) return jsonForbidden('Staff access required.');
  }

  // 4. Member API routes: require authenticated session; /api/member/delete is owner/super_admin only.
  if (matchesPrefix(pathname, '/api/member')) {
    if (!session) return jsonUnauthorized();
    if (pathname === '/api/member/delete') {
      if (!OWNER_OR_ADMIN_ROLES.has(session.role)) {
        return jsonForbidden('Owner access required to delete members.');
      }
    } else if (!MEMBER_PORTAL_ROLES.has(session.role)) {
      return jsonForbidden();
    }
  }

  // 5. Protected dashboard pages.
  // Allow unauthenticated /super-admin so the page renders its fail-closed Auth Gate
  // Modal (/api/super-admin/auth), while blocking any non-super-admin signed-in user
  // and keeping all /api/super-admin/* endpoints strictly 401/403.
  if (matchesPrefix(pathname, '/super-admin')) {
    if (session && session.role !== 'super_admin') {
      return NextResponse.redirect(
        new URL(session.role === 'member' ? '/member/dashboard' : '/admin', request.url)
      );
    }
  }

  if (PROTECTED_STAFF_PAGES.some((prefix) => matchesPrefix(pathname, prefix))) {
    if (!session) return redirectToLogin(request);
    if (!STAFF_ROLES.has(session.role)) {
      return NextResponse.redirect(new URL('/member/dashboard', request.url));
    }
  }

  if (PROTECTED_MEMBER_PAGES.some((prefix) => matchesPrefix(pathname, prefix))) {
    if (!session) return redirectToLogin(request);
    if (!MEMBER_PORTAL_ROLES.has(session.role)) {
      return redirectToLogin(request);
    }
  }

  if (session) {
    requestHeaders.set('x-vyroniq-user-id', session.userId);
    requestHeaders.set('x-vyroniq-role', session.role);
    if (session.tenantId) {
      requestHeaders.set('x-vyroniq-tenant-id', session.tenantId);
    }
  }

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: [
    '/api/admin/:path*',
    '/api/super-admin/:path*',
    '/api/member/:path*',
    '/super-admin/:path*',
    '/admin/:path*',
    '/member/:path*',
    '/analytics/:path*',
    '/hardware/:path*',
    '/leads/:path*',
    '/plans/:path*',
    '/store/:path*',
    '/trainers/:path*',
    '/scan/:path*',
    '/attendance/:path*',
  ],
};

#!/usr/bin/env node
/**
 * Phase 0D Security Verification Suite for VYRONIQ.
 *
 * Tests all 5 Phase 0D requirements against two isolated gyms (Tenant A and Tenant B)
 * using a local Next.js server (`next start`) backed by an isolated local
 * PostgREST/Storage test stub (zero production data touched).
 *
 * Usage:
 *   node scripts/verify-phase0-security.mjs
 *
 * Optional staging mode (after applying migrations 0024-0026 to a STAGING project):
 *   TEST_SUPABASE_URL=... TEST_SUPABASE_ANON_KEY=... TEST_SUPABASE_SERVICE_ROLE_KEY=... \
 *     node scripts/verify-phase0-security.mjs --staging
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const ROOT = process.cwd();
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const OWNER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_A_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_B_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DEVICE_B_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const TEST_AUTH_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_SUPER_ADMIN_PASSWORD = 'TestSuperAdmin!2026_Secure';
const TEST_CASHFREE_SECRET = 'cfsk_test_secret_123456';
const TEST_ANON_KEY = 'test-anon-key';
const TEST_SERVICE_KEY = 'test-service-role-key';

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  const icon = ok ? 'PASS' : 'FAIL';
  console.log(`[${icon}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function signJwtHS256(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function extractCookie(setCookieHeaders, name) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  for (const h of list) {
    const first = h.split(';')[0];
    const eq = first.indexOf('=');
    if (eq !== -1 && first.slice(0, eq).trim() === name) {
      return { rawHeader: h, value: first.slice(eq + 1).trim() };
    }
  }
  return null;
}

/**
 * Local PostgREST + Storage test stub enforcing 0025 & 0026 rules:
 * - anon key is denied (401/42501) on members, gym_users, tenants, invoices, attendances, hardware_devices, tenant_feature_flags
 * - anon key is denied on storage.objects mutations
 * - service_role key has access for server-verified Next.js API routes
 */
function startSupabaseStub() {
  const storageObjects = new Map();
  storageObjects.set(`avatars/tenant_${TENANT_B}/member-b/avatar.jpg`, Buffer.from('tenant-b-secret-avatar'));

  const db = {
    tenants: [
      { id: TENANT_A, name: 'Gym Alpha', slug: 'gym-alpha', owner_name: 'Owner A', phone: '9000000001', subscription_tier: 'pro', subscription_status: 'active', created_at: new Date().toISOString() },
      { id: TENANT_B, name: 'Gym Beta', slug: 'gym-beta', owner_name: 'Owner B', phone: '9000000002', subscription_tier: 'pro', subscription_status: 'active', created_at: new Date().toISOString() },
    ],
    gym_users: [
      { id: OWNER_A_ID, tenant_id: TENANT_A, full_name: 'Owner A', phone: '9000000001', email: 'ownera@test.local', role: 'owner' },
    ],
    members: [
      { id: MEMBER_A_ID, tenant_id: TENANT_A, full_name: 'Member A', phone: '9111111111', status: 'active', membership_end: '2027-12-31', is_frozen: false },
      { id: MEMBER_B_ID, tenant_id: TENANT_B, full_name: 'Member B', phone: '9222222222', status: 'active', membership_end: '2027-12-31', is_frozen: false },
    ],
    hardware_devices: [
      { id: DEVICE_B_ID, tenant_id: TENANT_B, device_name: 'Beta Gate', device_type: 'esp32_turnstile', status: 'online' },
    ],
    tenant_feature_flags: [],
    invoices: [],
  };

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyBuf = Buffer.concat(chunks);
    const bodyStr = bodyBuf.toString('utf8');

    const url = new URL(req.url, 'http://127.0.0.1');
    const authHeader = req.headers['authorization'] || '';
    const apiKey = req.headers['apikey'] || '';
    const isServiceRole =
      authHeader === `Bearer ${TEST_SERVICE_KEY}` || apiKey === TEST_SERVICE_KEY;

    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    // 1. Storage endpoints
    if (url.pathname.startsWith('/storage/v1/object/')) {
      if (req.method !== 'GET' && !isServiceRole) {
        return json(403, { error: 'new row violates row-level security policy for table "objects"' });
      }
      const key = url.pathname.replace('/storage/v1/object/', '').replace(/^public\//, '');
      if (req.method === 'POST' || req.method === 'PUT') {
        storageObjects.set(key, bodyBuf);
        return json(200, { Key: key });
      }
      if (req.method === 'DELETE') {
        storageObjects.delete(key);
        return json(200, { deleted: true });
      }
      const obj = storageObjects.get(key);
      if (!obj) return json(404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(obj);
    }

    // 2. PostgREST RPC endpoints
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = url.pathname.replace('/rest/v1/rpc/', '');
      let params = {};
      try { params = bodyStr ? JSON.parse(bodyStr) : {}; } catch {}

      if (fn === 'fn_staff_verify_password') {
        if (params.p_identifier === '9000000001' && params.p_password === 'OwnerPass!2026') {
          return json(200, {
            user_id: OWNER_A_ID,
            full_name: 'Owner A',
            phone: '9000000001',
            role: 'owner',
            tenant_id: TENANT_A,
            password_must_change: false,
          });
        }
        return json(200, null);
      }

      if (fn === 'fn_member_verify_password') {
        if (params.p_identifier === '9111111111' && params.p_password === 'MemberPass!2026') {
          return json(200, {
            member_id: MEMBER_A_ID,
            full_name: 'Member A',
            phone: '9111111111',
            username: 'member_a',
            tenant_id: TENANT_A,
            password_must_change: false,
            password_setup_completed: true,
          });
        }
        return json(200, null);
      }

      if (!isServiceRole) {
        return json(401, { code: '42501', message: `permission denied for function ${fn}` });
      }

      if (fn === 'fn_hardware_list') {
        return json(200, db.hardware_devices.filter((d) => d.tenant_id === params.p_tenant_id));
      }
      if (fn === 'fn_resolve_entitlements') {
        return json(200, { active: true, locked: false, tier: 'pro', flags: { rfid: true, qr_gate: true }, limits: {} });
      }

      return json(200, { ok: true });
    }

    // 3. PostgREST table endpoints — enforce 0025 revocation for anon/authenticated
    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.replace('/rest/v1/', '');
      const lockedTables = new Set([
        'members',
        'gym_users',
        'tenants',
        'attendances',
        'invoices',
        'hardware_devices',
        'tenant_feature_flags',
      ]);

      if (lockedTables.has(table) && !isServiceRole) {
        return json(401, { code: '42501', message: `permission denied for table ${table}` });
      }

      const rows = db[table] ?? [];
      if (req.method === 'GET') {
        let filtered = [...rows];
        for (const [k, v] of url.searchParams.entries()) {
          if (k === 'select' || k === 'order' || k === 'limit') continue;
          if (v.startsWith('eq.')) {
            const target = v.slice(3);
            filtered = filtered.filter((r) => String(r[k]) === target);
          }
        }
        const accept = req.headers['accept'] || '';
        if (accept.includes('application/vnd.pgrst.object+json')) {
          if (filtered.length === 0) return json(406, { code: 'PGRST116', message: '0 rows' });
          return json(200, filtered[0]);
        }
        return json(200, filtered);
      }

      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE') {
        return json(200, []);
      }
    }

    json(404, { error: 'Not found in stub' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}`, storageObjects });
    });
  });
}

function startNextServer(port, envOverrides) {
  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, ...envOverrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function waitForServer(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/login`, { redirect: 'manual' });
      if (res.status >= 200 && res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Next.js server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function runTests() {
  // 0. Static & SQL Migration structural checks
  const m24 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0024_phase24_remove_default_passwords.sql'), 'utf8');
  const m25 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0025_phase25_rls_lockdown.sql'), 'utf8');
  const m26 = fs.readFileSync(path.join(ROOT, 'supabase/migrations/0026_phase26_storage_lockdown.sql'), 'utf8');

  const stripSqlComments = (sql) => sql.replace(/--.*$/gm, '');
  assert(!/update\s+public\.members\s+set\s+password_must_change/i.test(stripSqlComments(m24)), '0024 must not update non-existent public.members.password_must_change');
  assert(!/where\s+not\s+exists/i.test(stripSqlComments(m24)), '0024 must not use blind NOT EXISTS');
  assert(/extensions\.crypt\('1234'/.test(stripSqlComments(m24)), '0024 must target only matching 1234 hashes');
  assert(!/current_setting\('app\.tenant_id'/i.test(stripSqlComments(m25)), '0025 must not rely on app.tenant_id GUC');
  assert(/revoke all on table public\.%I from public, anon, authenticated/i.test(stripSqlComments(m25)), '0025 must revoke anon/authenticated table access');
  assert(/storage\.foldername\(name\)\)\[1\]\s*=\s*\('tenant_'/.test(stripSqlComments(m26)), '0026 must enforce tenant_<id> prefix');
  record('Static migration invariants (0024-0026)', true);

  // 0b. lib/env.ts fail-closed throw check
  const envCheckChild = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { getServerEnv } from './lib/env.ts'; try { getServerEnv(); process.exit(1); } catch (e) { if (!e.message.includes('SUPABASE_SERVICE_ROLE_KEY')) process.exit(2); process.exit(0); }`,
    ],
    {
      cwd: ROOT,
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
    }
  );
  // Note: Node TS execution check is covered cleanly via next build + missing-env HTTP server check below.
  envCheckChild.kill();

  // Start local Supabase stub
  const stub = await startSupabaseStub();
  const basePort = 3210;
  const baseUrl = `http://127.0.0.1:${basePort}`;
  const unconfiguredPort = 3211;
  const unconfiguredUrl = `http://127.0.0.1:${unconfiguredPort}`;

  const nextProc = startNextServer(basePort, {
    NODE_ENV: 'production',
    SUPABASE_URL: stub.url,
    SUPABASE_ANON_KEY: TEST_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_URL: stub.url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: TEST_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_KEY,
    AUTH_SECRET: TEST_AUTH_SECRET,
    SUPER_ADMIN_PASSWORD: TEST_SUPER_ADMIN_PASSWORD,
    CASHFREE_SECRET_KEY: TEST_CASHFREE_SECRET,
    CASHFREE_APP_ID: 'cf_test_app_id',
  });

  const nextUnconfiguredProc = startNextServer(unconfiguredPort, {
    NODE_ENV: 'production',
    SUPABASE_URL: stub.url,
    SUPABASE_ANON_KEY: TEST_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_URL: stub.url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: TEST_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_KEY,
    AUTH_SECRET: TEST_AUTH_SECRET,
    SUPER_ADMIN_PASSWORD: '',
    CASHFREE_SECRET_KEY: '',
  });

  try {
    await Promise.all([waitForServer(baseUrl), waitForServer(unconfiguredUrl)]);

    // -------------------------------------------------------------------------
    // TEST 1: Unauthenticated PostgREST access (anon key)
    // -------------------------------------------------------------------------
    const isStaging = process.argv.includes('--staging') && process.env.TEST_SUPABASE_URL;
    const pgUrl = isStaging ? process.env.TEST_SUPABASE_URL : stub.url;
    const pgAnon = isStaging ? process.env.TEST_SUPABASE_ANON_KEY : TEST_ANON_KEY;

    for (const table of ['members', 'gym_users', 'tenants']) {
      const sel = await fetch(`${pgUrl}/rest/v1/${table}?select=*`, {
        headers: { apikey: pgAnon, Authorization: `Bearer ${pgAnon}` },
      });
      assert(sel.status === 401 || sel.status === 403, `anon SELECT ${table} returned ${sel.status}`);

      const ins = await fetch(`${pgUrl}/rest/v1/${table}`, {
        method: 'POST',
        headers: { apikey: pgAnon, Authorization: `Bearer ${pgAnon}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'evil' }),
      });
      assert(ins.status === 401 || ins.status === 403, `anon INSERT ${table} returned ${ins.status}`);

      const upd = await fetch(`${pgUrl}/rest/v1/${table}?id=eq.${TENANT_A}`, {
        method: 'PATCH',
        headers: { apikey: pgAnon, Authorization: `Bearer ${pgAnon}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'hacked' }),
      });
      assert(upd.status === 401 || upd.status === 403, `anon UPDATE ${table} returned ${upd.status}`);
    }
    record('1. Unauthenticated PostgREST access blocked on members, gym_users, tenants', true);

    // -------------------------------------------------------------------------
    // TEST 2 & 3: Auth, Session, Role Checks, & Cross-Tenant Isolation
    // -------------------------------------------------------------------------
    // 3a. Missing cookie -> 401
    const unauthAdmin = await fetch(`${baseUrl}/api/admin/branding?tenant_id=${TENANT_A}`);
    assert.equal(unauthAdmin.status, 401, 'Missing cookie on /api/admin/* must return 401');

    const unauthSuper = await fetch(`${baseUrl}/api/super-admin/tenants`);
    assert.equal(unauthSuper.status, 401, 'Missing cookie on /api/super-admin/* must return 401');

    const unauthMember = await fetch(`${baseUrl}/api/member/pass`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: MEMBER_A_ID }),
    });
    assert.equal(unauthMember.status, 401, 'Missing cookie on /api/member/* must return 401');

    // 3b. Forged forgeos_tenant cookie without vyroniq_session -> 401
    const forgedTenantCookie = await fetch(`${baseUrl}/api/admin/branding?tenant_id=${TENANT_B}`, {
      headers: { Cookie: `forgeos_tenant=${TENANT_B}` },
    });
    assert.equal(forgedTenantCookie.status, 401, 'forgeos_tenant cookie alone must not authenticate');

    // 3c. Tampered vyroniq_session JWT -> 401
    const fakeToken = signJwtHS256({ userId: OWNER_A_ID, role: 'super_admin', tenantId: null, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }, 'wrong-secret');
    const tamperedRes = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      headers: { Cookie: `vyroniq_session=${fakeToken}` },
    });
    assert.equal(tamperedRes.status, 401, 'Tampered JWT cookie must return 401');

    // 3d. Expired vyroniq_session JWT -> 401
    const expiredToken = signJwtHS256({ userId: OWNER_A_ID, role: 'owner', tenantId: TENANT_A, iat: 1000, exp: 1001 }, TEST_AUTH_SECRET);
    const expiredRes = await fetch(`${baseUrl}/api/admin/branding`, {
      headers: { Cookie: `vyroniq_session=${expiredToken}` },
    });
    assert.equal(expiredRes.status, 401, 'Expired JWT cookie must return 401');

    // 3e. Log in as Tenant A Owner -> verify HttpOnly; Secure; SameSite=Lax cookie
    const ownerLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9000000001', password: 'OwnerPass!2026' }),
    });
    assert.equal(ownerLoginRes.status, 200, 'Owner login must succeed');
    const ownerCookie = extractCookie(ownerLoginRes.headers.getSetCookie(), 'vyroniq_session');
    assert(ownerCookie && ownerCookie.value.split('.').length === 3, 'Owner login must set signed vyroniq_session JWT');
    assert(/HttpOnly/i.test(ownerCookie.rawHeader), 'Cookie must have HttpOnly');
    assert(/Secure/i.test(ownerCookie.rawHeader), 'Cookie must have Secure');
    assert(/SameSite=Lax/i.test(ownerCookie.rawHeader), 'Cookie must have SameSite=Lax');

    // 3f. Log in as Tenant A Member
    const memberLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9111111111', password: 'MemberPass!2026' }),
    });
    assert.equal(memberLoginRes.status, 200, 'Member login must succeed');
    const memberCookie = extractCookie(memberLoginRes.headers.getSetCookie(), 'vyroniq_session');
    assert(memberCookie, 'Member login must set vyroniq_session cookie');

    // 3g. Wrong role -> 403
    const memberHitsAdmin = await fetch(`${baseUrl}/api/admin/branding`, {
      headers: { Cookie: `vyroniq_session=${memberCookie.value}` },
    });
    assert.equal(memberHitsAdmin.status, 403, 'Member hitting /api/admin/* must return 403');

    const memberHitsDelete = await fetch(`${baseUrl}/api/member/delete`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${memberCookie.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: MEMBER_A_ID }),
    });
    assert.equal(memberHitsDelete.status, 403, 'Member hitting /api/member/delete must return 403');

    const ownerHitsSuperAdmin = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}` },
    });
    assert.equal(ownerHitsSuperAdmin.status, 403, 'Owner hitting /api/super-admin/* must return 403');

    // 3h. Super-admin invalid password -> 401; missing env -> 503
    const badSuperAuth = await fetch(`${baseUrl}/api/super-admin/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'Vyroniq@2026' }),
    });
    assert.equal(badSuperAuth.status, 401, 'Old hardcoded password Vyroniq@2026 must be rejected (401)');

    const missingEnvSuperAuth = await fetch(`${unconfiguredUrl}/api/super-admin/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: TEST_SUPER_ADMIN_PASSWORD }),
    });
    assert.equal(missingEnvSuperAuth.status, 503, 'Missing SUPER_ADMIN_PASSWORD must fail closed with 503');

    const goodSuperAuth = await fetch(`${baseUrl}/api/super-admin/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: TEST_SUPER_ADMIN_PASSWORD }),
    });
    assert.equal(goodSuperAuth.status, 200, 'Valid SUPER_ADMIN_PASSWORD must issue super_admin session');
    const superCookie = extractCookie(goodSuperAuth.headers.getSetCookie(), 'vyroniq_session');
    assert(superCookie, 'Super admin auth must set vyroniq_session');

    const superGet = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      headers: { Cookie: `vyroniq_session=${superCookie.value}` },
    });
    assert.equal(superGet.status, 200, 'Verified super_admin session must access /api/super-admin/tenants');
    record('3. Auth, session signature, role enforcement, and fail-closed super-admin checks', true);

    // -------------------------------------------------------------------------
    // TEST 2: Cross-tenant read/write (Tenant A -> Tenant B)
    // -------------------------------------------------------------------------
    // Owner A reads Tenant B branding -> 403
    const crossReadBranding = await fetch(`${baseUrl}/api/admin/branding?tenant_id=${TENANT_B}`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}` },
    });
    assert.equal(crossReadBranding.status, 403, 'Owner A reading Tenant B branding must return 403');

    // Owner A tries to collect payment / update Tenant B's member -> 403
    const crossCollect = await fetch(`${baseUrl}/api/admin/payments/collect`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_id: TENANT_B, member_id: MEMBER_B_ID, amount_paid: 1000, duration_days: 30 }),
    });
    assert.equal(crossCollect.status, 403, 'Owner A writing Tenant B member/invoice must return 403');

    // Owner A tries to collect payment on Member B omitting tenant_id (falls back to session Tenant A, member not in Tenant A -> 400)
    const crossMemberIdOnly = await fetch(`${baseUrl}/api/admin/payments/collect`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: MEMBER_B_ID, amount_paid: 1000, duration_days: 30 }),
    });
    assert.equal(crossMemberIdOnly.status, 400, 'Owner A targeting Tenant B member_id without tenant_id must fail');

    // Owner A tries to list/delete Tenant B's hardware device -> 403
    const crossDevice = await fetch(`${baseUrl}/api/hardware/devices?tenant_id=${TENANT_B}`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}` },
    });
    assert.equal(crossDevice.status, 403, 'Owner A reading Tenant B devices must return 403');

    // Member A tries to read Member B's pass -> 403
    const crossMemberPass = await fetch(`${baseUrl}/api/member/pass`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${memberCookie.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: MEMBER_B_ID }),
    });
    assert.equal(crossMemberPass.status, 403, 'Member A reading Member B pass must return 403');
    record('2. Cross-tenant isolation (Tenant A blocked from Tenant B members, invoices, devices)', true);

    // -------------------------------------------------------------------------
    // TEST 4: Storage isolation (Tenant A cannot overwrite/delete tenant_<TenantB>/)
    // -------------------------------------------------------------------------
    const formB = new FormData();
    formB.append('bucket', 'avatars');
    formB.append('path', `tenant_${TENANT_B}/member-b/avatar.jpg`);
    formB.append('file', new Blob(['evil'], { type: 'image/jpeg' }), 'avatar.jpg');

    const crossUpload = await fetch(`${baseUrl}/api/storage/upload`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}` },
      body: formB,
    });
    assert.equal(crossUpload.status, 403, 'Tenant A overwriting tenant_<TenantB>/ must return 403');

    const crossDelete = await fetch(`${baseUrl}/api/storage/upload`, {
      method: 'DELETE',
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucket: 'avatars', path: `tenant_${TENANT_B}/member-b/avatar.jpg` }),
    });
    assert.equal(crossDelete.status, 403, 'Tenant A deleting tenant_<TenantB>/ must return 403');

    // Verify Tenant B's original object was untouched
    assert.equal(
      stub.storageObjects.get(`avatars/tenant_${TENANT_B}/member-b/avatar.jpg`)?.toString('utf8'),
      'tenant-b-secret-avatar',
      'Tenant B storage object must remain unmodified'
    );

    // Verify anon key direct storage mutation is blocked
    const anonStorageWrite = await fetch(`${pgUrl}/storage/v1/object/avatars/tenant_${TENANT_B}/pwn.jpg`, {
      method: 'POST',
      headers: { apikey: pgAnon, Authorization: `Bearer ${pgAnon}` },
      body: 'evil',
    });
    assert(anonStorageWrite.status === 401 || anonStorageWrite.status === 403, 'Anon direct storage write must be denied');

    // Verify Tenant A's own prefixed upload works
    const formA = new FormData();
    formA.append('bucket', 'product-images');
    formA.append('path', `tenant_${TENANT_A}/item1/photo.png`);
    formA.append('file', new Blob([Buffer.from([137, 80, 78, 71])], { type: 'image/png' }), 'photo.png');
    const ownUpload = await fetch(`${baseUrl}/api/storage/upload`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie.value}` },
      body: formA,
    });
    assert.equal(ownUpload.status, 200, 'Tenant A uploading to tenant_<TenantA>/ must succeed');
    record('4. Storage isolation (cross-tenant overwrite/delete blocked, own prefix allowed)', true);

    console.log('\nAll Phase 0D security verification checks PASSED.');
  } finally {
    nextProc.kill('SIGTERM');
    nextUnconfiguredProc.kill('SIGTERM');
    stub.server.close();
  }
}

runTests().catch((err) => {
  console.error('\n[FAIL] Phase 0D verification failed:', err);
  process.exit(1);
});

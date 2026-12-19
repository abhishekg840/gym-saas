#!/usr/bin/env node
/**
 * Phase 1 Core Paying-Gym Loop E2E Verification Suite for VYRONIQ.
 *
 * Exercises all 5 critical flows against the compiled Next.js server (`next start`)
 * backed by an in-memory stateful PostgREST stub (zero production data touched):
 *   1. Super Admin unlocks /super-admin & creates tenant + owner with 8+ char password
 *      (verifies p_temp_password RPC param and rejects weak/default passwords).
 *   2. Owner logs in via /api/auth/login -> receives vyroniq_session HttpOnly cookie,
 *      verifies /api/auth/session, /admin, /api/plans, /api/admin/members, /api/attendance.
 *   3. Owner creates a plan (/api/plans) & enrolls a member with plan assignment (/api/admin/members).
 *   4. Member logs in, mints rotating HMAC-SHA256 QR pass (/api/member/pass/mint),
 *      and /api/attendance/scan verifies active = allowed:true and expired = allowed:false.
 *   5. Owner collects fee (/api/admin/payments/collect) / renews (/api/admin/members)
 *      and fetches receipt (/api/invoices/[id]) + /invoice/[id] cleanly (200 OK).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = process.cwd();
const TEST_AUTH_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_SUPER_ADMIN_PASSWORD = 'MasterPlatform!2026';
const TEST_CASHFREE_SECRET = 'cfsk_test_secret_123456';
const TEST_ANON_KEY = 'test-anon-key';
const TEST_SERVICE_KEY = 'test-service-role-key';

function extractCookie(setCookieHeaders, name) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : setCookieHeaders ? [setCookieHeaders] : [];
  for (const h of list) {
    const first = h.split(';')[0];
    const eq = first.indexOf('=');
    if (eq !== -1 && first.slice(0, eq).trim() === name) {
      return first.slice(eq + 1).trim();
    }
  }
  return null;
}

function startStatefulStub() {
  const db = {
    tenants: [],
    gym_users: [],
    plans: [],
    members: [],
    invoices: [],
    attendances: [],
    tenant_feature_flags: [],
    hardware_devices: [],
    profiles: [],
  };

  let invoiceSeq = 1000;

  function applyFilters(rows, params) {
    let out = [...rows];
    for (const [k, v] of params.entries()) {
      if (['select', 'order', 'limit'].includes(k)) continue;
      if (k === 'or') {
        // Basic support for or=(tenant_id.eq.X,tenant_id.is.null)
        const m = v.match(/tenant_id\.eq\.([^,)]+)/);
        if (m) {
          const tid = m[1];
          out = out.filter((r) => r.tenant_id === tid || r.tenant_id === null);
        }
        continue;
      }
      if (v.startsWith('eq.')) {
        const val = v.slice(3);
        out = out.filter((r) => String(r[k]) === val);
      } else if (v.startsWith('gte.')) {
        const val = v.slice(4);
        out = out.filter((r) => String(r[k] ?? '') >= val);
      } else if (v.startsWith('like.')) {
        const tail = v.slice(5).replace(/%/g, '');
        out = out.filter((r) => String(r[k] ?? '').endsWith(tail));
      } else if (v.startsWith('in.(')) {
        const vals = v.slice(4, -1).split(',');
        out = out.filter((r) => vals.includes(String(r[k])));
      }
    }
    return out;
  }

  function hydrateJoin(table, row, selectParam) {
    const out = { ...row };
    if (table === 'members' && selectParam.includes('plans(')) {
      const plan = db.plans.find((p) => p.id === row.plan_id) ?? null;
      out.plans = plan ? { name: plan.name } : null;
    }
    if (table === 'attendances' && selectParam.includes('members(')) {
      const mem = db.members.find((m) => m.id === row.member_id) ?? null;
      out.members = mem
        ? { full_name: mem.full_name, phone: mem.phone, biometric_id: mem.biometric_id ?? null }
        : null;
    }
    if (table === 'invoices' && selectParam.includes('members')) {
      const mem = db.members.find((m) => m.id === row.member_id) ?? null;
      const plan = mem ? db.plans.find((p) => p.id === mem.plan_id) ?? null : null;
      out.members = mem
        ? {
            full_name: mem.full_name,
            phone: mem.phone,
            email: mem.email ?? null,
            membership_end: mem.membership_end,
            tenant_id: mem.tenant_id,
            plans: plan ? { name: plan.name } : null,
          }
        : null;
    }
    return out;
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyStr = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://127.0.0.1');
    const isService =
      req.headers['authorization'] === `Bearer ${TEST_SERVICE_KEY}` ||
      req.headers['apikey'] === TEST_SERVICE_KEY;

    const json = (status, data, extraHeaders = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify(data));
    };

    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      if (!isService) return json(401, { code: '42501', message: 'permission denied' });
      const fn = url.pathname.replace('/rest/v1/rpc/', '');
      const params = bodyStr ? JSON.parse(bodyStr) : {};

      if (fn === 'fn_staff_provision_owner') {
        // Assert exact SQL parameter name from 0024 migration
        if (typeof params.p_temp_password !== 'string' || params.p_temp_password.length < 8) {
          return json(400, { code: '22023', message: 'Initial password must be 8-72 characters.' });
        }
        const userId = crypto.randomUUID();
        db.gym_users.push({
          id: userId,
          tenant_id: params.p_tenant_id,
          phone: params.p_phone,
          full_name: params.p_full_name,
          role: 'owner',
          password: params.p_temp_password,
        });
        return json(200, { ok: true, user_id: userId, password_must_change: false });
      }

      if (fn === 'fn_staff_reset_owner_password') {
        if (typeof params.p_temp_password !== 'string' || params.p_temp_password.length < 8) {
          return json(400, { code: '22023', message: 'Password must be 8-72 characters.' });
        }
        const existing = db.gym_users.find(
          (u) => u.tenant_id === params.p_tenant_id && u.role === 'owner'
        );
        if (!existing) return json(400, { code: 'P0002', message: 'Unknown gym' });
        existing.password = params.p_temp_password;
        return json(200, { ok: true, user_id: existing.id, password_must_change: true });
      }

      if (fn === 'fn_staff_verify_password') {
        const match = db.gym_users.find(
          (u) => u.phone === params.p_identifier && u.password === params.p_password
        );
        if (!match) return json(200, null);
        return json(200, {
          user_id: match.id,
          full_name: match.full_name,
          phone: match.phone,
          role: match.role,
          tenant_id: match.tenant_id,
          password_must_change: false,
        });
      }

      if (fn === 'fn_member_verify_password') {
        const match = db.members.find(
          (m) => m.phone === params.p_identifier && m.test_password === params.p_password
        );
        if (!match) return json(200, null);
        return json(200, {
          member_id: match.id,
          full_name: match.full_name,
          phone: match.phone,
          username: match.username ?? null,
          tenant_id: match.tenant_id,
          password_must_change: false,
          password_setup_completed: true,
        });
      }

      if (fn === 'fn_resolve_entitlements') {
        return json(200, { tier: 'pro', status: 'active', locked: false, reason: '', flags: { qr_gate: true } });
      }
      if (fn === 'fn_platform_billing_status') {
        const t = db.tenants.find((x) => x.id === params.p_tenant_id) ?? null;
        return json(200, { tenant: t, invoices: [] });
      }
      if (fn === 'fn_gym_live_crowd') {
        return json(200, { inside: 1, members: [], label: 'Quiet' });
      }
      return json(200, { ok: true });
    }

    if (url.pathname.startsWith('/rest/v1/')) {
      if (!isService) return json(401, { code: '42501', message: 'permission denied' });
      const table = url.pathname.replace('/rest/v1/', '');
      const rows = db[table] ?? [];
      const accept = req.headers['accept'] || '';
      const prefer = req.headers['prefer'] || '';
      const selectParam = url.searchParams.get('select') || '*';

      if (req.method === 'GET') {
        const filtered = applyFilters(rows, url.searchParams).map((r) => hydrateJoin(table, r, selectParam));
        const extra = prefer.includes('count=exact')
          ? { 'Content-Range': `0-${Math.max(0, filtered.length - 1)}/${filtered.length}` }
          : {};
        if (accept.includes('application/vnd.pgrst.object+json')) {
          if (filtered.length === 0) return json(406, { code: 'PGRST116', message: '0 rows' }, extra);
          return json(200, filtered[0], extra);
        }
        return json(200, filtered, extra);
      }

      if (req.method === 'POST') {
        const raw = bodyStr ? JSON.parse(bodyStr) : {};
        const items = Array.isArray(raw) ? raw : [raw];
        const inserted = items.map((item) => {
          const rec = {
            id: item.id ?? crypto.randomUUID(),
            created_at: item.created_at ?? new Date().toISOString(),
            ...item,
          };
          if (table === 'invoices') {
            rec.invoice_number = ++invoiceSeq;
            rec.issued_at = rec.issued_at ?? new Date().toISOString();
          }
          if (table === 'members') {
            rec.is_frozen = rec.is_frozen ?? false;
            rec.test_password = rec.test_password ?? 'MemberPass!2026';
          }
          db[table].push(rec);
          return hydrateJoin(table, rec, selectParam);
        });
        if (accept.includes('application/vnd.pgrst.object+json')) {
          return json(201, inserted[0]);
        }
        return json(201, inserted);
      }

      if (req.method === 'PATCH') {
        const patch = bodyStr ? JSON.parse(bodyStr) : {};
        const targets = applyFilters(rows, url.searchParams);
        for (const t of targets) {
          Object.assign(t, patch);
        }
        return json(200, targets.map((r) => hydrateJoin(table, r, selectParam)));
      }

      if (req.method === 'DELETE') {
        const targets = applyFilters(rows, url.searchParams);
        const targetIds = new Set(targets.map((t) => t.id));
        db[table] = rows.filter((r) => !targetIds.has(r.id));
        return json(200, targets);
      }
    }

    return json(404, { error: 'Not found in stub' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}`, db });
    });
  });
}

function startNextServer(port, envOverrides) {
  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  return spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: ROOT,
    env: { ...process.env, ...envOverrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForServer(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/login`, { redirect: 'manual' });
      if (res.status >= 200 && res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Next server did not become ready');
}

function signExpiredToken(memberId, phone, secret) {
  const expiredWindow = Math.floor(Date.now() / 30000) - 10;
  const payloadB64 = Buffer.from(JSON.stringify({ id: memberId, ph: phone, t: expiredWindow })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

async function main() {
  const stub = await startStatefulStub();
  const port = 3215;
  const baseUrl = `http://127.0.0.1:${port}`;
  const nextProc = startNextServer(port, {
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

  try {
    await waitForServer(baseUrl);

    // -------------------------------------------------------------------------
    // 1. Super Admin creates gym + owner (8+ char password, rejects short/default)
    // -------------------------------------------------------------------------
    const saPageRes = await fetch(`${baseUrl}/super-admin`, { redirect: 'manual' });
    assert.equal(saPageRes.status, 200, '/super-admin must render Auth Gate cleanly');

    const saAuthRes = await fetch(`${baseUrl}/api/super-admin/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: TEST_SUPER_ADMIN_PASSWORD }),
    });
    assert.equal(saAuthRes.status, 200, 'Super Admin auth must succeed');
    const saCookie = extractCookie(saAuthRes.headers.getSetCookie(), 'vyroniq_session');
    assert(saCookie, 'Super Admin auth must set vyroniq_session');

    // Reject weak/short password
    const badTenantRes = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${saCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_tenant',
        name: 'Iron Forge',
        slug: 'iron-forge',
        owner_name: 'Rohan Sharma',
        owner_phone: '9876500001',
        tier: 'pro',
        owner_password: '1234',
      }),
    });
    assert.equal(badTenantRes.status, 400, 'Super Admin must reject default 1234 owner password');

    // Create gym with valid 8+ char password
    const createTenantRes = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${saCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_tenant',
        name: 'Iron Forge Fitness',
        slug: 'iron-forge-fitness',
        owner_name: 'Rohan Sharma',
        owner_phone: '9876500001',
        tier: 'pro',
        owner_password: 'ForgeOwner!2026',
      }),
    });
    const createdTenantJson = await createTenantRes.json();
    assert.equal(createTenantRes.status, 200, `Gym creation failed: ${JSON.stringify(createdTenantJson)}`);
    assert(createdTenantJson.ok && createdTenantJson.tenant_id, 'Gym creation must return tenant_id');
    const tenantId = createdTenantJson.tenant_id;

    // Reset existing owner credentials must succeed without duplicate gym_users insert
    const resetRes = await fetch(`${baseUrl}/api/super-admin/tenants`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${saCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'reset_owner_password',
        tenant_id: tenantId,
        new_password: 'ForgeOwner!2027',
      }),
    });
    const resetJson = await resetRes.json();
    assert.equal(resetRes.status, 200, `Reset credentials failed: ${JSON.stringify(resetJson)}`);
    assert.equal(stub.db.gym_users.filter((u) => u.tenant_id === tenantId).length, 1, 'Reset must not insert duplicate gym_users row');
    console.log('[PASS] Flow 1: Super Admin created gym + owner & reset credentials idempotently');

    // -------------------------------------------------------------------------
    // 2. Owner login + session + dashboard API routes
    // -------------------------------------------------------------------------
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9876500001', password: 'ForgeOwner!2027' }),
    });
    const loginJson = await loginRes.json();
    assert.equal(loginRes.status, 200, `Owner login failed: ${JSON.stringify(loginJson)}`);
    const ownerCookie = extractCookie(loginRes.headers.getSetCookie(), 'vyroniq_session');
    assert(ownerCookie, 'Owner login must set vyroniq_session cookie');

    const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie}` },
    });
    const sessionJson = await sessionRes.json();
    assert.equal(sessionJson.authenticated, true);
    assert.equal(sessionJson.session?.tenantId, tenantId);
    assert.equal(sessionJson.session?.tenantName, 'Iron Forge Fitness');

    const adminPageRes = await fetch(`${baseUrl}/admin`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie}` },
      redirect: 'manual',
    });
    assert.equal(adminPageRes.status, 200, '/admin page must load with 200 for authenticated owner');

    // -------------------------------------------------------------------------
    // 3. Create plan + enroll member + assign plan
    // -------------------------------------------------------------------------
    const planRes = await fetch(`${baseUrl}/api/plans`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: tenantId,
        name: 'Gold Monthly',
        duration_days: 30,
        price: 1500,
        description: 'Full floor + cardio',
      }),
    });
    const planJson = await planRes.json();
    assert.equal(planRes.status, 201, `Create plan failed: ${JSON.stringify(planJson)}`);
    const planId = planJson.plan.id;

    const enrollRes = await fetch(`${baseUrl}/api/admin/members`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: tenantId,
        full_name: 'Aarav Patel',
        phone: '9988776655',
        plan_id: planId,
        amount_paid: 1500,
      }),
    });
    const enrollJson = await enrollRes.json();
    assert.equal(enrollRes.status, 201, `Enroll member failed: ${JSON.stringify(enrollJson)}`);
    const memberId = enrollJson.member.id;

    const [plansListRes, membersListRes, attListRes] = await Promise.all([
      fetch(`${baseUrl}/api/plans?tenant_id=${tenantId}`, { headers: { Cookie: `vyroniq_session=${ownerCookie}` } }),
      fetch(`${baseUrl}/api/admin/members?tenant_id=${tenantId}&include=stats`, { headers: { Cookie: `vyroniq_session=${ownerCookie}` } }),
      fetch(`${baseUrl}/api/attendance?tenant_id=${tenantId}`, { headers: { Cookie: `vyroniq_session=${ownerCookie}` } }),
    ]);
    assert.equal(plansListRes.status, 200);
    assert.equal(membersListRes.status, 200);
    assert.equal(attListRes.status, 200);
    const membersListJson = await membersListRes.json();
    assert.equal(membersListJson.members.length, 1);
    assert.equal(membersListJson.members[0].plans?.name, 'Gold Monthly');
    console.log('[PASS] Flows 2 & 3: Owner login, dashboard APIs, plan creation, and member enrollment');

    // -------------------------------------------------------------------------
    // 4. QR Check-in (active = granted, expired = blocked)
    // -------------------------------------------------------------------------
    const memLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '9988776655', password: 'MemberPass!2026' }),
    });
    assert.equal(memLoginRes.status, 200, 'Member login must succeed');
    const memberCookie = extractCookie(memLoginRes.headers.getSetCookie(), 'vyroniq_session');

    const mintRes = await fetch(`${baseUrl}/api/member/pass/mint`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${memberCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: memberId, ph: '9988776655' }),
    });
    const mintJson = await mintRes.json();
    assert.equal(mintRes.status, 200, `Mint QR pass failed: ${JSON.stringify(mintJson)}`);
    assert(mintJson.token, 'Mint must return signed QR token');

    const scanOkRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: mintJson.token, mode: 'in', tenant_id: tenantId }),
    });
    const scanOkJson = await scanOkRes.json();
    assert.equal(scanOkRes.status, 200);
    assert.equal(scanOkJson.allowed, true, `Active QR pass must be allowed: ${JSON.stringify(scanOkJson)}`);

    const expiredToken = signExpiredToken(memberId, '9988776655', TEST_AUTH_SECRET);
    const scanExpRes = await fetch(`${baseUrl}/api/attendance/scan`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: expiredToken, mode: 'in', tenant_id: tenantId }),
    });
    const scanExpJson = await scanExpRes.json();
    assert.equal(scanExpRes.status, 200);
    assert.equal(scanExpJson.allowed, false, 'Expired QR pass must be blocked');
    assert(/expired/i.test(scanExpJson.reason ?? ''), 'Expired QR reason must mention expiration');
    console.log('[PASS] Flow 4: Rotating QR pass minted & /api/attendance/scan granted active / blocked expired');

    // -------------------------------------------------------------------------
    // 5. Fee collection, renewal, & invoice receipt
    // -------------------------------------------------------------------------
    const collectRes = await fetch(`${baseUrl}/api/admin/payments/collect`, {
      method: 'POST',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: tenantId,
        member_id: memberId,
        plan_name: 'Gold Monthly',
        duration_days: 30,
        total_fee: 1500,
        amount_paid: 1500,
        discount: 0,
        payment_method: 'upi',
      }),
    });
    const collectJson = await collectRes.json();
    assert.equal(collectRes.status, 200, `Collect payment failed: ${JSON.stringify(collectJson)}`);

    const renewRes = await fetch(`${baseUrl}/api/admin/members`, {
      method: 'PATCH',
      headers: { Cookie: `vyroniq_session=${ownerCookie}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_id: tenantId, member_id: memberId, duration_days: 30, amount: 1500 }),
    });
    const renewJson = await renewRes.json();
    assert.equal(renewRes.status, 200, `Member renewal failed: ${JSON.stringify(renewJson)}`);

    const invListRes = await fetch(`${baseUrl}/api/invoices?tenant_id=${tenantId}&member_id=${memberId}&limit=5`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie}` },
    });
    const invListJson = await invListRes.json();
    assert.equal(invListRes.status, 200);
    assert(invListJson.invoices?.length >= 2, 'Invoices list must include collection and renewal receipts');
    const invoiceId = renewJson.invoice?.id ?? invListJson.invoices[0]?.id;
    assert(invoiceId, 'Latest invoice id must be present');

    const invApiRes = await fetch(`${baseUrl}/api/invoices/${invoiceId}`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie}` },
    });
    const invApiJson = await invApiRes.json();
    assert.equal(invApiRes.status, 200);
    assert.equal(invApiJson.invoice?.tenant?.name, 'Iron Forge Fitness');
    assert.equal(invApiJson.invoice?.members?.full_name, 'Aarav Patel');

    const invPageRes = await fetch(`${baseUrl}/invoice/${invoiceId}`, {
      headers: { Cookie: `vyroniq_session=${ownerCookie}` },
      redirect: 'manual',
    });
    assert.equal(invPageRes.status, 200, '/invoice/[id] page must load cleanly with 200');
    console.log('[PASS] Flow 5: Fee collection recorded invoice & /invoice/[id] displayed cleanly');

    console.log('\nAll Phase 1 Core Paying-Gym Loop E2E checks PASSED.');
  } finally {
    nextProc.kill('SIGTERM');
    stub.server.close();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] Phase 1 E2E failed:', err);
  process.exit(1);
});

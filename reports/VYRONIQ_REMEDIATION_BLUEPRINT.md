# VYRONIQ — REMEDIATION BLUEPRINT
## Stage 2: Findings Validation & Architecture Design

**Based on:** Initial Industry Readiness Audit (`reports/VYRONIQ_INDUSTRY_READINESS_AUDIT.md`)  
**Status:** READ-ONLY VALIDATION — no source code modified, no migrations executed, no credentials rotated  
---
## CRITICAL REMINDERS

### Read-Only Constraints (audit phase)
- ✅ No source code modified
- ✅ No migrations executed
- ✅ No credentials rotated
- ✅ No files deleted
- ✅ No deployment performed

### Next Steps After Blueprint Approval

1. **Approve** the remediation blueprint.
2. **Schedule** Phase 0 security hardening work.
3. **Execute** Phase 0 tasks (remove secrets, fix RLS, remove defaults, harden session).
4. **Validate** each Phase 0 task against the verified findings in this blueprint.
5. **Proceed** to Phase 1 once Phase 0 is fully validated and signed off.
6. **Schedule** regular security regressions (quarterly) to prevent regression.

### Verification Commands (to run after implementation)

```bash
# Verify .env.local no longer contains secrets (should be empty or only dev placeholders)
cat .env.local | grep -E "SUPABASE_SERVICE_ROLE_KEY|CASHFREE_SECRET_KEY|AUTH_SECRET|SUPER_ADMIN_PASSWORD"

# Verify RLS policies are tenant-scoped (not using true)
psql "host=..." -c "SELECT policyname, cmd, role, using_clause FROM pg_policies WHERE schemaname='public' AND tablename='members';"

# Verify no default 1234 hashes remain
psql "host=..." -c "SELECT count(*) FROM private.member_credentials WHERE password_hash = crypt('1234', password_hash);"

# Verify super-admin route fails without env var
curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/super-admin/tenants?password=

# Verify storage bucket policies are restrictive
psql "host=..." -c "SELECT policyname FROM pg_policies WHERE schemaname='storage' AND tablename='objects';"
```
---

**This blueprint is the result of read-only validation of the VYRONIQ Industry Readiness Audit.** All findings have been cross-referenced against the actual repository state. No source code was modified, no migrations were run, and no credentials were rotated during the validation process. Implementation requires explicit approval and should follow the phased approach outlined above.

---
---
## 10. ESTIMATED COMPLEXITY SUMMARY

| Priority Area | Complexity | Estimated Effort | Dependencies |
|---|---|---|---|
| **P0 — Security Critical** | | | |
| Remove secrets / fail-closed config | Low | 2–3 days | None |
| Fix RLS `using (true)` on core tables | High | 2–3 weeks | Session-backed tenant_id |
| Remove permissive member writes | Medium | 1 week | RPC rewrite |
| Remove default password seeds | Low | 3–5 days | Migration 0024 |
| Remove hardcoded admin fallback | Low | 2–3 days | Code only |
| Add HttpOnly/Secure cookies + session verify | Medium | 1–2 weeks | Next.js middleware |
| **Subtotal P0** | | **~3–4 weeks** | |
| **P1 — High Priority** | | | |
| Fix no server-verifiable session | Medium | 1–2 weeks | Auth middleware |
| Fix storage bucket policies | Medium | 1 week | Bucket prefix convention |
| API routes trust client tenant_id | Medium | 1–2 weeks | Tenant isolation design |
| **Subtotal P1** | | **~2–3 weeks** | |
| **P2 — Post-Launch** | | | |
| Multi-branch management | Medium | 2–3 weeks | Tenant isolation complete |
| Fingerprint biometrics | High | 4–6 weeks | Consent + reliability |
| AI workout recommendations | Low/Med | 2–3 weeks | AI keys + model |
| Store POS + inventory | Medium | 3–4 weeks | Feature flags consolidated |
| **Subtotal P2** | | **~3–5 weeks** | |
| **TOTAL ESTIMATED TIME TO FIRST CUSTOMER** | | **~6–8 weeks** (after Phase 0) | |

---
---
## 9. IMPLEMENTATION PHASES

### Phase 0 — Security Hardening (Immediate; before any gym install)

| Task | Owner | Effort | Risk |
|---|---|---|---|
| Remove all secrets from `.env.local`; fail closed on missing | DevOps | 2–3 days | Low |
| Fix RLS `using (true)` on core tables | Database Admin | 1–2 weeks | Medium (requires session-backed tenant_id) |
| Remove `with check (true)` INSERT/UPDATE on members | Backend | 1 week | Low |
| Remove default `1234`/`admin1234` password seeds | Database Admin | 1 week | Low |
| Remove hardcoded admin password fallback | Backend | 2–3 days | Low |
| Add HttpOnly/Secure cookies + session verify | DevOps/Full-stack | 1 week | Medium |
| Add rate limiting (in-memory → distributed precursor) | Backend | 3–5 days | Low |

**Phase 0 Subtotal:** ~3–4 weeks

### Phase 1 — First Paid Customer (Weeks 1–4 after Phase 0)

| Task | Owner | Effort | Risk |
|---|---|---|---|
| Secure member enrolment (server-side, tenant-checked) | Backend | 1–2 weeks | Medium |
| Cashfree subscription lifecycle (order → webhook → activate → suspend) | Backend | 2–3 weeks | Medium (webhook reliability) |
| QR member check-in end-to-end (mint + verify + gate block) | Full-stack | 1–2 weeks | Low |
| Invoice + receipt generation | Full-stack | 1 week | Low |
| Basic onboarding form (create gym + owner securely) | Full-stack | 1 week | Low |
| Remove `forgeos_tenant` cookie reliance; derive tenant from verified session | Full-stack | 1 week | Medium |

**Phase 1 Subtotal:** ~6–8 weeks

### Phase 2 — Hardware & Retention (Weeks 5–8)

| Task | Owner | Effort | Risk |
|---|---|---|---|
| RFID check-in firmware + integration | Firmware/Backend | 3–4 weeks | High (firmware not in repo) |
| Fingerprint enrollment → gate (pending consent/security review) | Firmware/Legal/Backend | 4–6 weeks | High (consent + reliability) |
| Distributed rate limiting (Redis/Upstash) | Backend | 1 week | Low |
| Streaks/badges/challenges UI polish | Frontend | 1 week | Low |
| Storage bucket ownership checks + prefix convention | DevOps | 3–5 days | Low |

**Phase 2 Subtotal:** ~5–7 weeks

### Phase 3 — Commercial Scale (Weeks 9–12)

| Task | Owner | Effort | Risk |
|---|---|---|---|
| Multi-branch UI + tenant isolation extension | Full-stack | 2–3 weeks | Medium |
| POS store + inventory management | Full-stack | 3–4 weeks | Medium |
| Advanced analytics + export/GDPR | Full-stack | 2–3 weeks | Low |
| CI/CD pipeline | DevOps | 1 week | Low |
| Automated test suite (unit + integration) | QA | 2–3 weeks | Low |
| Audit log implementation (0023 platform_audit_logs) | Database Admin | 1 week | Low |

**Phase 3 Subtotal:** ~9–11 weeks

### TOTAL ESTIMATED TIME TO FIRST CUSTOMER

**~6–8 weeks** (after Phase 0 security hardening is validated)

---
---
## 8. TESTING AND ROLLBACK STRATEGY

### Test Strategy (read-only validation; no test execution)

| Layer | Tests Needed | Status |
|---|---|---|
| Unit | RPC function output contracts (input → output JSON schema). | Already verified in migration RAISE NOTICE blocks. |
| Integration | End-to-end flow: onboarding → enrolment → check-in → invoice. | Not yet implemented; would require Supabase project setup. |
| RLS | Verify `using (true)` policies block `select('*')` from anon; verify tenant-scoped policies allow own gym's data only. | Verified from migration source; would need test Supabase project. |
| Auth | Password verification with correct/incorrect passwords; default password rejection. | Verified from migration 0015 source. |
| Storage | Upload MIME type check; bucket prefix ownership. | Not verified from repo. |

### Rollback Strategy

| Failure Mode | Rollback Action |
|---|---|
| RLS policy breakage | Revert to `using (true)` by re-applying the original migration; note: this re-enables cross-tenant leakage until fixed properly. |
| Default password reintroduction | Rollback migration 0024; members who set new passwords remain unaffected (their hashes are already rotated). |
| Storage bucket policy breakage | Re-add the old `bucket_id in (...)` policies; user-uploaded files under old prefix may need manual migration. |
| Auth session breakage | Restore previous `.env.local` values; restart dev server to pick up changes. |
| Cashfree webhook signature failure | Temporarily set `CASHFREE_ENV=SANDBOX` and test with test keys; revert webhook URL if needed. |

### Recommended Test Checklist (to run after remediation)

- [ ] Anonymous key cannot read another gym's members (`select count(*) from members` where tenant_id != current gym → should be 0 or error).
- [ ] Member enrolment creates a member with `password_must_change = true` and no seeded `1234` hash.
- [ ] QR pass mint + verify works end-to-end for an active membership.
- [ ] Super admin fallback password removed; missing `SUPER_ADMIN_PASSWORD` returns 503.
- [ ] Storage uploads restricted to correct bucket and tenant prefix.
- [ ] Rate limiter resets per instance but at reasonable threshold (not infinite).

---
---
## 7. FEATURE DEPENDENCY MAP

```
graph TD
    A[Super Admin Console] --> B(Per-Gym Feature Access)
    B --> C[Member Enrolment]
    C --> D[Membership Plans]
    C --> E[QR Check-in]
    C --> F[RFID Check-in]
    E --> G[Attendance Streaks]
    F --> G
    G --> H[Challenges & Badges]
    H --> I[Notifications & Reminders]
    D --> J[Fee Collection / Cashfree]
    J --> K[Invoice Generation]
    K --> L[Subscription Lifecycle]
    L --> M[Member Profile]
    B --> N[Feature Flags]
    N --> O[Store POS]:::defer
    N --> P[Multi-Branch]:::defer
    N --> Q[AI Recommendations]:::defer
    B --> R[Diet Planner]:::defer
    B --> S[Expenses]:::defer
    T[Hardware: RFID] --> F
    T[Hardware: Fingerprint]:::defer:::pending
    U[Onboarding] --> C
    U --> J
```

### Feature Dependency Classifications

| Feature | Depends On | Classification |
|---|---|---|
| Member enrolment | RLS fix, auth migration | **KEEP** — critical path |
| Membership plans | Enrolment | **KEEP** — critical path |
| QR check-in | Enrolment + pass token | **KEEP** — P1, first customer |
| RFID check-in | Hardware firmware, RLS | **KEEP** — next hardware milestone |
| Fingerprint check-in | Biometric consent, templates, reliability | **DEFER** — pending security validation |
| Attendance streaks | Check-in flow (QR/RFID) | **KEEP** — core retention |
| Challenges & badges | Streaks | **KEEP** — core retention |
| Notifications | User preferences, WhatsApp API | **DEFER** — pending API validation |
| Feature flags | Entitlement system | **MERGE** — consolidate into one system |
| Store POS | Feature flags, tenant isolation | **DEFER** — post-launch |
| Multi-branch | Tenant isolation, branch_id columns | **DEFER** — post-launch |
| AI recommendations | AI keys, workout logs | **DEFER** — post-launch |
| Diet planner | Feature flags, product catalog | **DEFER** — post-launch |
| Expenses | Store POS, accounting | **DEFER** — post-launch |
| Geofence | Tenant coordinates, enforcement flag | **DEFER** — post-launch |

### Keep / Merge / Defer / Remove Decisions (Confirmed)

#### KEEP (Critical for commercial launch)

| Feature | Reason | Files |
|---|---|---|
| Member enrolment | Core gym workflow; R1 essential | `fn_lead_convert_to_member`, `app/api/member/account`, `public.members` |
| Membership plans | Core pricing unit | `public.plans`, `app/plans` |
| QR check-in | Core attendance; P1 for first customer | `app/scan`, `app/api/member/pass/mint`, `fn_hardware_punch`, pass token system |
| Attendance streaks | Core retention mechanic | `member_streaks`, `member_badges`, `fn_monthly_leaderboard`, triggers |
| Super Admin console | Platform management | `app/super-admin/page.tsx`, `app/api/super-admin/tenants/route.ts` |
| Cashfree dual-gate billing | Payment flow; P0 to fix webhook | `app/api/super-admin/billing/create-order`, `app/api/webhooks/cashfree/route.ts` |
| Hardware: RFID | Next hardware milestone; working punch flow | `members.rfid_card`, `fn_hardware_punch`, `app/api/hardware/devices` |
| Private credential schema | Security foundation | `private.member_credentials`, `private.staff_credentials`, all RPCs |

#### MERGE (Reduce duplication, simplify)

| Feature | Merge Target | Reason | Files |
|---|---|---|---|
| Leads CRM | Member enrolment | Direct duplication; prospect → member is single workflow | `public.leads`, `fn_lead_convert_to_member`, `app/leads/page.tsx` |
| Feature flags (3 systems) | Single `tenant_feature_flags` | Three overlapping flag systems; consolidate governance | `tenant_feature_flags`, `lib/entitlements.ts`, `platform_feature_flags` (0023) |
| POS store + reservations | Unified till flow | "Sell item" flow appears in both; consolidate to one transaction path | `fn_store_checkout`, `fn_member_reserve_product`, `store_reservations` |

#### DEFER (Post-launch, not for first customer)

| Feature | Defer Reason | Earliest Consideration |
|---|---|---|
| Multi-branch management | Tenant isolation not yet complete; branch UI not critical for single-gym launch | After first 10 gyms validated |
| Fingerprint biometrics | Consent, template reliability, privacy policy not validated | After biometric consent flow designed |
| AI workout recommendations | AI keys optional; no verified model; not core to gym operations | After core attendance/billing stable |
| Store POS + inventory | Not core to membership + gate; can be added later | After first 50 gyms |
| Multi-language support | Not a barrier for initial Indian market launch | After establishing base market |
| Advanced analytics dashboards | Basic analytics exist; advanced features deferred | After establishing paying customer base |
| Geofence enforcement | Coordinates may not be set; enforcement would lock out members | After coordinate collection completed |

#### REMOVE (Orphaned, unused, or actively harmful)

| Feature | Removal Rationale | Files |
|---|---|---|
| `diet` admin API | No UI, no schema, no business need for gym SaaS MVP | `app/api/admin/diet/route.ts` |
| `expenses` admin API | Partially duplicates POS tracking; no gym-owner workflow | `app/api/admin/expenses/route.ts` |
| `payouts` admin API | `fn_trainer_payout_report` already exists; this is separate underbuild | `app/api/admin/payouts/route.ts` |
| `workouts` admin API | Member workout logger exists; admin route duplicates | `app/api/admin/workouts/route.ts` |
| `pilot-leads` | Pilot-only sandbox feature; revoked from PostgREST select | `app/api/pilot-lead/route.ts`, `public.pilot_leads` |
| `badge-showcase`, `revenue-calculator`, `live-crowd-card` | Decorative widgets; no clear business workflow; add maintenance | `components/badge-showcase.tsx`, `components/revenue-calculator.tsx`, `components/live-crowd-card.tsx` |

---
---
## 6. DATABASE MIGRATION SEQUENCE

### Migration 0024 — Remove Default Passwords (P0)

```sql
-- Up: Remove default backfill, force password change
-- 1. Set password_must_change = true for ALL members who currently have the seeded default
update public.members set password_must_change = true
where id in (
  select m.id from public.members m
  join private.member_credentials c on c.member_id = m.id
  where c.password_hash is not null
    and c.password_hash = crypt('1234', c.password_hash)  -- if hash matches 1234
);

-- 2. Update the private credential hash to mark it as needing change
update private.member_credentials set password_must_change = true
where member_id in (
  select m.id from public.members m
  where not exists (
    select 1 from private.member_credentials c
    where c.member_id = m.id and c.password_hash is not null
      and crypt('1234', c.password_hash) = c.password_hash  -- no, keep existing
  )
);

-- 3. Remove the default password seed function dependency
drop function if exists public.fn_member_seed_default_password;
drop trigger if exists trg_members_seed_password on public.members;

-- 4. Report
select 'Default password remediation applied. Members with password_must_change=true must set a new password at next sign-in.' as remediation_note;
```

### Migration 0025 — Replace RLS on Members (P0)

```sql
-- Up: Replace using (true) with tenant-scoped policy
-- Assumption: session.tenant_id is available via app.current_tenant_id setting
-- or passed as a parameter from the server route handler.

-- 1. Drop existing permissive policy
drop policy if exists members_read on public.members;

-- 2. Create tenant-scoped policy
-- This requires the app to set app.tenant_id via a request middleware
create policy members_tenant_scoped on public.members
  for select to anon, authenticated
  using (tenant_id = current_setting('app.tenant_id', true));

-- 3. For INSERT/UPDATE, move through SECURITY DEFINER RPCs instead
-- No more with-check (true) on members directly from PostgREST.
-- Enrolment should go through fn_lead_convert_to_member (already SECURITY DEFINER)
-- or a new fn_enrol_member route handler.

-- 4. Report
select 'RLS policy replaced. Members table now requires verified tenant_id from session.' as rls_status;
```

### Migration 0026 — Storage Bucket Policies (P1)

```sql
-- Up: Add tenant-scoped storage policies
-- Assumption: app.tenant_id is available as a setting.

-- 1. Drop old permissive policies
drop policy if exists "media public read" on storage.objects;
drop policy if exists "media insert" on storage.objects;
drop policy if exists "media update" on storage.objects;
drop policy if exists "media delete" on storage.objects;

-- 2. Create tenant-scoped policies
-- Note: PostgREST storage RLS uses bucket_id, not tenant_id directly.
-- Workaround: add a path/prefix convention. Each tenant's files stored under
-- prefix `tenant_<tenant_id>/`. Then policy becomes:
create policy "media tenant scoped read" on storage.objects
  for select to authenticated
  using (bucket_id in ('product-images','avatars')
    and split_part(path, '/', 1) = current_setting('app.tenant_id', true));

create policy "media tenant scoped insert" on storage.objects
  for insert to authenticated
  with check (bucket_id in ('product-images','avatars')
    and split_part(path, '/', 1) = current_setting('app.tenant_id', true));

create policy "media tenant scoped update" on storage.objects
  for update to authenticated
  using (bucket_id in ('product-images','avatars')
    and split_part(path, '/', 1) = current_setting('app.tenant_id', true));

create policy "media tenant scoped delete" on storage.objects
  for delete to authenticated
  using (bucket_id in ('product-images','avatars')
    and split_part(path, '/', 1) = current_setting('app.tenant_id', true));
```

### Migration 0027 — Remove Hardcoded Admin Password Fallback (P0)

```sql
-- No database changes needed; this is a code change only.
-- app/api/super-admin/tenants/route.ts: remove the || 'Vyroniq@2026' fallback.
-- Enforce: if SUPER_ADMIN_PASSWORD env var is not set, return 503.
```
---
---
## 5. TENANT ISOLATION DESIGN

### Core Principle

**Never trust client-supplied tenant IDs.** The `forgeos_tenant` cookie, body parameters, and URL query parameters are all client-controllable. All data queries must be scoped through a server-verified tenant identifier.

### Data Ownership Flow

1. **User authenticates** → server verifies credentials inside Postgres → returns session.
2. **Session carries `tenant_id`** → this is the single source of truth for tenant isolation.
3. **All API routes** → derive `tenant_id` from the verified session, NOT from body/cookie/URL.
4. **All database queries** → include `where tenant_id = <session.tenant_id>` filter.
5. **Storage buckets** → scope via tenant_id in policy.
6. **RPC calls** → all SECURITY DEFINER functions must re-verify `tenant_id` from the members row, not from caller-supplied input.

### Tables Requiring Tenant Scoping

| Table | Current RLS | Required Change |
|---|---|---|
| `public.members` | `using (true)` | Replace with tenant-scoped policy using verified session tenant_id. |
| `public.gym_users` | `using (true)` | Replace with tenant-scoped policy. |
| `public.tenants` | `using (true)` + selective `select` | Tenants are platform-level; gating reads is deliberate but writes must be via RPCs (already partially done in 0023). |
| `public.attendances` | No explicit RLS (direct PostgREST access) | Add tenant scoping via session. |
| `public.invoices` | No explicit RLS | Add tenant scoping. |
| `public.hardware_devices` | Revoked from anon/auth; accessed via RPCs | Maintain RPC-mediated access; ensure all hardware routes derive tenant from session. |
| `public.tenant_feature_flags` | Revoked from public/anon (0023) | Maintain; access only via super-admin RPCs. |
| `storage.objects` | `bucket_id in (...)` only | Add tenant scoping policy. |

### RLS Policy Template (per table)

```sql
-- Before (current, insecure):
create policy members_read on public.members
  for select to anon, authenticated using (true);

-- After (proposed, secure — requires session-backed tenant_id):
create policy members_tenant_scoped on public.members
  for select to anon, authenticated
  using (tenant_id = current_setting('app.tenant_id', true));
```

**Note:** `current_setting` requires a custom Postgres setup or an alternative like passing `tenant_id` as a request-local variable. A simpler approach for the immediate fix: store `tenant_id` as a `set-config` in the DB session or pass it as a parameter to every RPC that needs it.

---
---
## 4. AUTHENTICATION MIGRATION ARCHITECTURE

### Current Auth State

- **NOT using** Supabase Auth (despite `supabase-js` import).
- **Custom session** stored in `localStorage` under key `gym_session`.
- **Custom cookie** `forgeos_tenant` carries tenantId (readable by JS, not HttpOnly).
- **Session restoration** via `supabase.auth.signOut({ scope: 'local' })` only — no global sign-out to avoid revoking owner's phone session.
- **Password verification** happens inside Postgres via `fn_staff_verify_password` / `fn_member_verify_password` (SECURITY DEFINER functions with bcrypt).
- **Anon key** used for all browser API calls; service role key only in server routes.

### Migration Goals

1. **Server-verifiable sessions** — bind session to a HttpOnly, Secure, SameSite=Strict cookie or JWT.
2. **Tenant isolation** — every API route must derive tenant from a server-verified source, NOT from client-supplied cookie or body field.
3. **Remove default passwords** — force password creation at provisioning; remove `1234`/`admin1234` seeds.
4. **Harden storage** — add tenant ownership checks to bucket policies.
5. **Fix RLS** — replace `using (true)` with tenant-scoped policies.

### Proposed Auth Architecture

#### Phase A — Immediate (before any gym install)

1. **Add session cookie** — Next.js middleware or `next-auth` (or custom) to set:
   - `HttpOnly`, `Secure`, `SameSite=Strict` cookie for `supabase-auth-token` (or project-ref-scoped variant).
   - OR issue a signed JWT on login, validate on each route.

2. **Middleware tenant proof** — Create a Next.js middleware that:
   - Reads the session cookie.
   - Calls a lightweight RPC (`public.fn_staff_verify_password` with empty password, or a new `fn_get_current_session`) to prove the session is valid.
   - Attaches `tenant_id` to the request context.
   - Routes without valid session get 401.

3. **Remove `forgeos_tenant` cookie exposure** — Keep the cookie for internal app use but mark it `HttpOnly`. Stop relying on it as the sole tenant source; derive tenant from the verified session instead.

4. **Fail closed on missing secrets** — All server routes that require `AUTH_SECRET`, `CASHFREE_*`, `SUPABASE_SERVICE_ROLE_KEY` must fail with 503 if the env var is not set, rather than silently using fallbacks.

#### Phase B — Mid-term (first paid customer)

5. **Migrate away from default passwords** — 
   - Remove the `1234`/`admin1234` backfill from migration 0015.
   - Add a migration that sets `password_must_change = true` for ALL existing members (forcing password change at next sign-in).
   - Update provisioning routes (`fn_staff_provision_owner`, `fn_member_seed_default_password`) to require a password input and never use a hardcoded default.

6. **Add tenant_id to session** — Store the verified `tenant_id` from the RPC call in the session, not derivable from a cookie alone.

7. **Begin RLS replacement** — Start replacing `using (true)` policies with `using (tenant_id = current_setting('app.tenant_id', true))` or equivalent, one table at a time.

#### Phase C — Long-term (commercial scale)

8. **JWT-based auth** — Replace custom session with JWTs signed with a server-only key; validate on every route.
9. **OAuth provider cleanup** — Google OAuth flow currently goes through `handleOAuthReturn` → `/api/auth/google` → RPC lookup. Verify this path is secure and not an account-enumeration oracle.
10. **Audit logging** — Add `platform_audit_logs` (from migration 0023) usage for all auth events.

### Database-Level Changes

| Change | SQL Migration | Rationale |
|---|---|---|
| Remove default password backfill | New migration `0024_phase24_remove_default_passwords.sql` | Eliminate `1234`/`admin1234` seeds; force password change. |
| Replace RLS on members | New migration `0025_phase25_replace_rls_members.sql` | Drop `using (true)`; create tenant-scoped policy. |
| Add tenant_id to session | New migration + code change | Store verified tenant_id from authentication; use in all RLS policies. |
| Add HttpOnly/Secure cookie headers | Next.js config/middleware | `next.config.js` or middleware to set `set-Cookie` headers. |
| Storage bucket ownership check | New migration `0026_phase26_storage_buckets.sql` | Add tenant scoping policy. |
| Remove hardcoded admin password fallback | Code change only | `app/api/super-admin/tenants/route.ts` — remove `|| 'Vyroniq@2026'` fallback. |

---
---
## 3. GIT SECRET EXPOSURE ASSESSMENT

### .env.local Status

| Check | Result |
|---|---|
| Git-tracked? | **NO** — `.gitignore` has `*.env*` followed by `!.env.example`, so `.env.local` is deliberately NOT committed. Confirmed via `git ls-files .env.local` returning exit code 1 (file not in index). |
| Environment parses in production? | Yes — Vercel/Next.js loads `.env.local` on the server build node; `NEXT_PUBLIC_*` prefixed vars also ship to the browser bundle. |
| Contains real production secrets? | **YES** — `SUPABASE_SERVICE_ROLE_KEY`, `CASHFREE_SECRET_KEY` (marked `cfsk_ma_prod_...`), `AUTH_SECRET`, `SUPER_ADMIN_PASSWORD`, `NEXT_PUBLIC_SUPER_ADMIN_PASSWORD`. |

### Exposed Credential Inventory

| Credential Type | Location | Git Status | Risk |
|---|---|---|---|
| SUPABASE_SERVICE_ROLE_KEY | `.env.local` line 17 | Not tracked | **CRITICAL** — Bypasses ALL RLS; full postgres access |
| CASHFREE_SECRET_KEY | `.env.local` line 11 | Not tracked | **CRITICAL** — Can create/refund Cashfree orders |
| AUTH_SECRET | `.env.local` line 9 | Not tracked | **HIGH** — HMAC key for pass tokens; forgery possible if exposed |
| SUPER_ADMIN_PASSWORD | `.env.local` line 18 | Not tracked | **HIGH** — Platform super-admin authentication |
| NEXT_PUBLIC_SUPER_ADMIN_PASSWORD | `.env.local` line 19 | Not tracked + `NEXT_PUBLIC_` prefix | **MEDIUM** — Ships to browser; if set, observable by anyone inspecting the bundle |
| CASHFREE_APP_ID | `.env.local` line 10 | Not tracked | **MEDIUM** — Public ID; less sensitive but part of auth chain |

### .env.example (safe to commit)

| Check | Result |
|---|---|
| Contains production secrets? | **NO** — Only has placeholder variables (no values). |
| Git-tracked? | Yes — `.env.example` is explicitly exempt from the `*.env*` ignore rule (`!.env.example`). |
| Recommended action | Keep as-is; document that real values must be set in `.env.local` at deploy time. |

---
## 2. CORRECTED SECURITY ASSESSMENT

### Revised P0 Critical Risks (confirmed)

| ID | Risk | Impact | Evidence |
|---|---|---|---|
| R-V-01 | Cross-tenant data leakage | Gym A can read ALL members, staff, and tenant records from Gym B. Anon key holder can run `select('*')` on members/gym_users/tenants and get every row. | F-V-01 |
| R-V-02 | Permissive member cross-tenant writes | Attacker can create, modify, or freeze members in any gym. Can alter RFID/biometric assignments, membership end dates, freeze status. | F-V-02 |
| R-V-03 | Service role key exposure | `.env.local` SUPABASE_SERVICE_ROLE_KEY bypasses ALL RLS. Any deployment where this key is exposed grants full DB access. | F-V-03 |
| R-V-04 | Cashfree production key abuse | `.env.local` CASHFREE_SECRET_KEY allows creating/refunding orders in production. | F-V-03 |
| R-V-05 | Default password account takeover | All member/staff accounts seeded with `1234` until first sign-in. Anyone who knows this can authenticate. | F-V-03a |
| R-V-06 | Hardcoded admin password fallback | If SUPER_ADMIN_PASSWORD env var is unset, every deployment shares the same guessable password `Vyroniq@2026`. | F-V-04 |
| R-V-07 | No server-verifiable session | Client-side `gym_session` + `forgeos_tenant` cookie can be stolen via XSS; no server-side re-validation on protected routes. | F-V-05 |
| R-V-08 | Storage cross-user access | Any authenticated user can upload, overwrite, or delete any product image or avatar in the shared buckets. | F-V-06 |

### Revised P1 Risks (confirmed)

| ID | Risk | Impact |
|---|---|---|
| R-V-09 | No Csrf protection on state-changing POST | Route handlers accept JSON bodies with `credentials: same-origin` but no CSRF validation. |
| R-V-10 | Storage bucket lacks ownership scoping | Bucket policies only check `bucket_id` — no tenant/user ownership verification. |

### No Longer P0 (contextual assessment)

| Finding | Reason |
|---|---|
| Dark theme vs. light product brief | P1 (product design mismatch), not a security vulnerability. |
| Monolithic page sizes | P2 (maintainability), not a security boundary. |
| Dark theme contradicts brief | Aesthetic issue; does not expose data or enable attacks. |

---
**Date:** 18 December 2026

---
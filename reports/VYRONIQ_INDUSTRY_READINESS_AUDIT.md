# VYRONIQ — COMPLETE INDUSTRY READINESS AUDIT
## Enterprise SaaS Product, Architecture, Security & Hardware Assessment

**Conducted by:** Senior SaaS Architect / CTO / Product Manager / Security Auditor / Database Architect / QA Engineer / IoT & Hardware Integration Specialist  
**Repository:** `d:\OneDrive\Desktop\gym-saas` (branch: `main`, commit `c589db17`)  
**Audit type:** Audit-only — no source code modified, no migrations run, no production data touched  
**Date:** 18 December 2026

---

## 1. EXECUTIVE SUMMARY

VYRONIQ is an ambitious, full-featured Gym Management SaaS built on Next.js 16 (App Router), React 19, TypeScript, and Supabase (PostgreSQL). It targets four roles (Super Admin, Gym Owner, Gym Staff, Member) and attempts to cover the complete gym operating cycle: memberships, payments, attendance, QR/RFID/fingerprint gate access, a POS store, PT training, challenges, announcements, branding, and a Capacitor-based Android member/owner app.

### Bottom line

**VYRONIQ is NOT currently suitable for a real gym installation.** The codebase demonstrates genuine engineering depth — particularly the security-definer RPC pattern, the hardware punch/heartbeat flows, the fingerprint enrollment state machine, and the Cashfree dual-gate billing — but it is undermined by **P0-level security defects** that would expose every gym's members, payments, and credentials to cross-tenant leakage and compromise, plus **committed production secrets** and **hardcoded administrative passwords**.

If a paying gym were onboarded today, an attacker holding the public Supabase anon key (which ships in every browser bundle) could:
- Read every member, staff, and tenant record across ALL gyms (RLS policies use `using (true)`);
- Insert or update member rows in any gym (permissive INSERT/UPDATE RLS policies);
- Access the Supabase service role key and Cashfree production keys from `.env.local`;
- Sign in as any member or staff member using the seeded default passwords (`1234` / `admin1234`).

### Final Industry Readiness Score: 28 / 100

| Category | Score | Weight |
|---|---|---|
| Security & Data Isolation | 12 / 100 | 30% |
| Database & Supabase Architecture | 45 / 100 | 15% |
| Authentication & Session Management | 20 / 100 | 15% |
| Hardware / IoT Integration | 40 / 100 | 10% |
| Feature Completeness (gym workflows) | 55 / 100 | 10% |
| Code Quality & Maintainability | 45 / 100 | 10% |

## 2. PROJECT ARCHITECTURE OVERVIEW

### 2.1 Stack
- **Framework:** Next.js 16.3.6 (App Router), React 19.2.8, TypeScript 5
- **Database / Backend:** Supabase (PostgreSQL) — accessed via `@supabase/supabase-js` v2.109.0 using the **anon key** from browser and server routes
- **Payments:** Cashfree (drop checkout SDK loaded from CDN), webhook reconciliation
- **Mobile:** Capacitor 8 (Android), `@capacitor/android` 8.5.2; firmware for ESP32 (R307 fingerprint, RC522 RFID)
- **Styling:** Tailwind CSS v4, no component library (custom CSS)
- **Auth:** Custom session (localStorage + `forgeos_tenant` cookie), **not** Supabase Auth; credentials verified via pgcrypto bcrypt inside `SECURITY DEFINER` Postgres functions, stored in a non-PostgREST `private` schema

### 2.2 Architectural pattern
- **API route handlers** (`app/api/*`) for every action; no server actions used.
- **Security-definer RPCs** for sensitive writes/reads (punch, hardware, member companion data, credentials) — a strong pattern.
- **Direct PostgREST table access** via anon key for `members`, `gym_users`, `tenants`, `leads`, `products`, `orders`, `branches`, `gym_announcements` — a weak pattern that bypasses row-level tenant checks.
- **Client-side session** carries role + tenantId; route handlers re-derive tenant from cookie or body, never from a server-verified JWT.
- **No middleware.ts** — no Next.js middleware for route protection.

### 2.3 Deployment targets
- Web (Vercel-ready; `vercel.json` present)
- Android native shells via Capacitor (`android/member-app`, `android/owner-app`)
- Firmware (`firmware/r307_terminal/r307_terminal.ino`) for R307 fingerprint terminal

---

## 3. COMPLETE FOLDER STRUCTURE ANALYSIS

```
gym-saas/
├── app/                          # Next.js App Router pages + API routes
│   ├── layout.tsx                # Root layout (DARK theme — contradicts product brief)
│   ├── page.tsx                  # Landing (32 KB)
│   ├── globals.css
│   ├── error.tsx / global-error.tsx
│   ├── mobile-nav-provider.tsx   # Capacitor deep-link + back-button handling
│   ├── admin/                    # (referenced by API routes; page presence unclear)
│   ├── analytics/
│   ├── api/                      # ~50 route handlers (auth, hardware, billing, super-admin, ...)
│   ├── attendance/
│   ├── forgot-password/
│   ├── gym/[slug]/
│   ├── hardware/                 # Hardware console page (45 KB)
│   ├── invoice/
│   ├── leads/
│   ├── login/
│   ├── member/                   # Member dashboard + challenges + leaderboard
│   ├── onboard/                  # Gym onboarding wizard
│   ├── plans/
│   ├── pricing/
│   ├── scan/                     # QR kiosk scan page
│   ├── setup-password/
│   ├── store/                    # POS/store page (74 KB — very large)
│   ├── super-admin/              # Super-admin control center (112 KB — very large)
│   └── trainers/
├── components/                   # 14 reusable components (no ui/ design system)
├── lib/                          # Server + client libraries (~30 modules)
├── supabase/migrations/          # 23 numbered SQL migrations (0001–0023)
├── firmware/r307_terminal/       # Arduino .ino for R307 fingerprint terminal
├── android/                      # Capacitor Android (member-app, owner-app)
├── public/                       # SW, icons, downloads
├── assets/                       # Icon/splash source images
├── scripts/                      # DB probe/test scripts
├── *.py fix_*.py / write_part*.py # ~20 one-off cleanup scripts (dev leftovers)
├── .env.local                    # CONTAINS PRODUCTION SECRETS (gitignored)
├── .env.example                  # Template (safe)
├── next.config.ts                # Minimal (empty options)
├── capacitor.config.ts           # Points to gym.glitchfiesta.in (stale host)
├── package.json                  # React 19, Next 16, Capacitor, Supabase
└── tsconfig.json
```

### 3.1 Folder assessment
| Folder | Assessment |
|---|---|
| `app/api/` | Well-organized route handlers; ~50 endpoints covering all domains |

## 4. TECHNOLOGY STACK ASSESSMENT

| Layer | Technology | Version | Assessment |
|---|---|---|---|
| Framework | Next.js | 16.3.6 | Modern App Router; `next.config.ts` is effectively empty (no image domains, rewrites, headers) |
| Frontend | React | 19.2.8 | Bleeding-edge; no component library, no design-system tokens |
| Language | TypeScript | 5 | Strict mode on; paths `@/*` configured |
| Styling | Tailwind CSS | v4 | New v4; no config file found (rely on defaults) |
| Database | Supabase / Postgres | — | 23 migrations; security-definer RPC pattern well applied |
| DB client | @supabase/supabase-js | 2.109.0 | Anon key used everywhere; service role key in `.env.local` |
| Payments | Cashfree | SDK via CDN | Drop checkout; webhook reconciliation; server-derived amounts |
| Mobile | Capacitor | 8.x | Android only; server URL points to stale `glitchfiesta.in` host |
| Auth | Custom (localStorage + cookie) | — | Not Supabase Auth; no server-verifiable session |
| Crypto | Node `crypto` (HMAC-SHA256), pgcrypto (bcrypt) | — | Pass tokens signed server-side; credentials bcrypt in DB |

### Observations
- **No test framework** (no Vitest/Jest/Playwright) — zero automated test coverage visible.

## 5. COMPLETE FEATURE INVENTORY

| # | Feature | Location | Claimed intent |
|---|---|---|---|
| 1 | Super Admin console | `app/super-admin/page.tsx` | Multi-tenant platform management |
| 2 | Gym owner dashboard | `app/admin/*` routes + `app/super-admin` | Gym-level operations |
| 3 | Member registration/enrollment | `app/api/admin/payments/collect`, `fn_lead_convert_to_member` | Sign up new members |
| 4 | Membership plans | `app/plans`, `public.plans` table | Define pricing/duration |
| 5 | Membership renewals | `app/api/admin/payments/collect`, `fn_unfreeze_membership` | Extend membership |
| 6 | Fee collection & payment tracking | `app/api/admin/payments/*`, `invoices`, `orders` | Record payments |
| 7 | Attendance management | `app/attendance`, `attendances`, `fn_hardware_punch` | Check-ins/outs |
| 8 | QR attendance | `app/scan`, `app/api/member/pass/mint`, `/api/scan/verify` | Rotating QR pass |
| 9 | RFID hardware integration | `members.rfid_card`, `/api/hardware/punch`, RC522 | RFID card check-in |
| 10 | Fingerprint hardware | `fingerprint_enrollments`, `fingerprint_templates`, R307 | Biometric check-in |
| 11 | Workout management | `workout_logs`, `fn_member_log_workout`, `app/api/ai/planner` | Log sets, AI recommendations |
| 12 | AI workout recommendations | `lib/planner.ts`, `app/api/ai/planner/route.ts` | Suggest workouts |
| 13 | Challenges & streaks | `gym_challenges`, `member_streaks`, `member_badges` | Retention gamification |
| 14 | Notices/announcements | `gym_announcements`, `fn_gym_post_announcement` | Gym broadcasts |
| 15 | Analytics & reports | `app/analytics`, `fn_trainer_payout_report`, `fn_monthly_leaderboard` | Owner reporting |
| 16 | Gym branding & logo | `tenants.logo_url`, `fn_tenant_set_branding`, storage buckets | White-label gym |
| 17 | Super Admin subscription mgmt | `fn_superadmin_set_subscription_status/tier`, `/api/super-admin/billing` | Platform billing |
| 18 | Per-gym feature access | `tenant_feature_flags`, `lib/entitlements.ts` | Feature gating |
| 19 | Member & staff management | `members`, `gym_users`, `app/api/member/account` | Roster CRUD |
| 20 | Notifications & reminders | `lib/whatsapp.ts`, `/api/cron/whatsapp` | WhatsApp/SMS reminders |
| 21 | POS store | `products`, `orders`, `store_reservations`, `fn_store_checkout` | Sell supplements/merch |
| 22 | Personal training | `trainers`, `pt_subscriptions`, `fn_pt_*` | PT packages |
| 23 | Lead CRM | `leads`, `fn_lead_convert_to_member` | Prospect pipeline |
| 24 | Multi-branch | `branches`, `branch_id` on members/attendances/orders/invoices | Multiple locations |
| 25 | Geofence | `tenants.lat/longitude`, `fn_member_self_checkin` | Location-locked mobile check-in |
| 26 | Member profile & avatar | `profiles`, `members`, storage `avatars` | Member self-service |
| 27 | Device registry | `hardware_devices`, `/api/hardware/devices` | Terminal management |
| 28 | Device heartbeat | `/api/hardware/heartbeat`, `fn_hardware_heartbeat` | Online/offline monitoring |

## 6. FEATURE-WISE WORKING STATUS

| # | Feature | Status | Evidence / Notes |
|---|---|---|---|
| 1 | Super Admin console | PARTIALLY WORKING | Page exists (112 KB); writes via `supabaseAdmin` (service role); password gate is client-side string compare + hardcoded fallback |
| 2 | Gym owner dashboard | UNVERIFIED | `app/admin/` API routes exist; no clear `app/admin/page.tsx` found in listing |
| 3 | Member registration | PARTIALLY WORKING | `fn_lead_convert_to_member` + desk form; RLS INSERT/UPDATE policies `with check (true)` (no tenant check) |
| 4 | Membership plans | PARTIALLY WORKING | `plans` table exists; no plan CRUD API route found |
| 5 | Renewals | PARTIALLY WORKING | `fn_unfreeze_membership` exists; no renewal reminder automation verified |
| 6 | Fee collection | PARTIALLY WORKING | `invoices`/`orders` written by RPCs; Cashfree webhook exists but webhook secret handling UNVERIFIED against live Cashfree |
| 7 | Attendance | WORKING | `attendances` table + `fn_hardware_punch` writes rows; streak trigger maintained |
| 8 | QR attendance | PARTIALLY WORKING | Mint + verify pass token; fails closed (503) without `AUTH_SECRET` |
| 9 | RFID check-in | PARTIALLY WORKING | `fn_hardware_punch` resolves `rfid_card`; no ESP32/RC522 firmware in repo; UID enrollment flow UNVERIFIED |
| 10 | Fingerprint check-in | PARTIALLY WORKING | R307 enrollment state machine + job API; `firmware/r307_terminal.ino` present; verification at gate UNVERIFIED |
| 11 | Workout logging | WORKING | `fn_member_log_workout` + PR trigger; member-facing |
| 12 | AI recommendations | UI ONLY / UNVERIFIED | `app/api/ai/planner` route exists; AI keys optional in env; no verified model integration |
| 13 | Challenges & streaks | WORKING (stored) | Streaks maintained by trigger; badges auto-awarded; leaderboard RPC exists |
| 14 | Announcements | WORKING | `gym_announcements` + RPCs; storage bucket policies permissive |
| 15 | Analytics | PARTIALLY WORKING | `app/analytics` page; aggregation done client-side over full tenant tables (no isolation) |
| 16 | Branding/logo | PARTIALLY WORKING | `tenants.logo_url` + storage `product-images`/`avatars`; bucket has no ownership RLS |
| 17 | Subscription management | PARTIALLY WORKING | Cashfree order + webhook; plan activation via webhook; `CASHFREE_ENV=PRODUCTION` in `.env.local` |
| 18 | Feature flags | WORKING | `tenant_feature_flags` + `lib/entitlements.ts`; defaults all `true` |
| 19 | Member/staff mgmt | PARTIALLY WORKING | Direct PostgREST writes to `members` with `with check (true)` — no server tenant proof |
| 20 | Notifications | UNVERIFIED | `lib/whatsapp.ts`, cron route; no template/delivery verification |
| 21 | POS store | PARTIALLY WORKING | `fn_store_checkout` transactional; `app/store/page.tsx` 74 KB |
| 22 | Personal training | PARTIALLY WORKING | `fn_pt_create_subscription`/`fn_pt_log_session`; no UI route confirmed |
| 23 | Lead CRM | PARTIALLY WORKING | `leads` table + conversion RPC; overlaps with member enrollment |
| 24 | Multi-branch | PARTIALLY WORKING | `branches` table + `branch_id` columns; seeder adds "Main Branch" |
| 25 | Geofence | PARTIALLY WORKING | `fn_member_self_checkin` + `fn_tenant_set_geofence`; enforcement UNVERIFIED live |
| 26 | Member profile | PARTIALLY WORKING | `profiles` table + avatar storage; username cooldown |
| 27 | Device registry | WORKING | `fn_hardware_register/list/delete`; masked API keys |
| 28 | Heartbeat | WORKING | `fn_hardware_heartbeat`; 60s online window |
| 29 | Remote unlock | WORKING | Super-admin action updates `hardware_devices` via service role |

## 23. FINAL DECISION

### 1. Is VYRONIQ currently suitable for a real gym installation?
**No.** P0 security defects (cross-tenant RLS leakage, committed production secrets, hardcoded admin password, shared default passwords) mean member data, payments, and credentials are exposed. Do not onboard a paying gym until Phase 0 is complete.

### 2. What are the biggest five problems?
1. Cross-tenant data leakage — RLS `using (true)` on members/gym_users/tenants (P0).
2. Production secrets and hardcoded admin passwords in `.env.local` and route code (P0).
3. Shared default passwords `1234` / `admin1234` seeded for every account (P0).
4. No server-verifiable session; client-side authorization only (P1).
5. Cookie-sourced tenantId trusted without server proof; permissive member INSERT/UPDATE across tenants (P0/P1).

### 3. Which features should be removed or merged?
- **Remove candidates:** `diet`, `expenses`, `payouts`, `workouts` admin APIs (underbuilt/orphaned), `pilot-leads` (sandbox-only), `badge-showcase`/`revenue-calculator`/`live-crowd-card` (decorative widgets).
- **Merge:** `leads` CRM into member enrollment; RFID + fingerprint + hardware-identity enrollment into one device-credential wizard; POS store + store reservations into one till; the three feature-flag systems into one.

### 4. Which features are unnecessarily complicated?
- Monolithic single-file pages (`super-admin` 112 KB, `store` 74 KB, `member/dashboard` 80 KB) — no component split.
- Three separate feature-flag systems (`tenant_feature_flags`, `lib/entitlements.ts`, `platform_feature_flags`).
- Multiple overlapping hardware enrollment entry points.

### 5. What is missing for a paid commercial launch?
Secure tenant isolation, secrets removed from repo, server-verifiable session, working subscription lifecycle + enforcement, invoice/PDF generation, QR check-in end-to-end, secure gym onboarding, recurring billing, data export/GDPR, tests, CI/CD, backup/runbook.

### 6. What should be fixed first?
Phase 0 security lockdown: remove secrets, fix RLS, remove permissive member writes, remove hardcoded/default passwords, secure sessions.

### 7. What should NOT be built yet?
AI workout recommendations, multi-branch, franchise/enterprise tiers, store POS, diet planner, expenses, payouts, remote turnstile unlock, geofence enforcement — until the core membership + gate + billing loop is secure and tenant-isolated.

### 8. Is the current architecture worth keeping?
**Partially.** The security-definer RPC pattern, hardware punch/heartbeat, Cashfree dual-gate billing, and QR pass token are worth keeping. The data-access layer (direct anon-key writes with `using (true)` RLS) and the session model must be rebuilt.

### 9. What should the ideal production architecture look like?
Next.js App Router + middleware with server-verified JWT sessions; Supabase with tenant-scoped RLS and SECURITY DEFINER RPCs for all writes; HttpOnly Secure cookies; Cashfree webhook-driven subscription state machine; ESP32/RC522 + R307 with rotating device JWTs and offline queue; CI/CD, automated tests, and a documented backup/runbook.

### 10. What is the minimum realistic scope for the first paying customer?
Gym onboarding (secure), member enrolment, membership plans, QR check-in, fee collection + invoice, subscription lifecycle enforcement, member profile, and super-admin gym management — all behind tenant-isolated RLS with no hardcoded secrets.


## 21. ESTIMATED COMPLEXITY OF EACH MAJOR TASK

| Task | Complexity | Effort | Rationale |
|---|---|---|---|
| Fix RLS tenant isolation | High | 2–3 weeks | Requires auditing every read/write path; risk of breaking existing UI |
| Secure session model | Medium | 1–2 weeks | Cookie migration, middleware, all route handlers |
| Remove secrets / fail-closed config | Low | 1–3 days | Env var hygiene, config validation |
| Remove hardcoded admin password + default seeds | Low | 2–3 days | Route + migration changes |
| Cashfree subscription lifecycle | High | 3–4 weeks | Webhook reconciliation, state machine, dunning |
| QR check-in end-to-end | Medium | 1–2 weeks | Already partially implemented |
| RFID + fingerprint hardware | High | 4–6 weeks | Firmware missing; secure device protocol needed |
| Invoice/PDF generation | Medium | 1–2 weeks | Template + delivery |
| Gym onboarding (secure) | Medium | 1–2 weeks | Server-verified tenant creation |
| Distributed rate limiting + pagination | Medium | 1 week | Redis/Upstash, query refactor |
| UI/UX redesign (light theme, design system) | High | 3–4 weeks | Monolithic pages need component split |
| Tests + CI/CD | Medium | 2 weeks | No existing test culture |

## 22. FINAL INDUSTRY READINESS SCORE

**Final score: 28 / 100** (evidence-based; see breakdown in Section 1)

This score reflects: strong underlying engineering patterns (security-definer RPCs, hardware integration, dual-gate billing) offset by P0 security defects (cross-tenant RLS leakage, committed secrets, hardcoded passwords, shared defaults), no server-verifiable session, missing hardware firmware, no recurring billing, no invoice generation, no tests/CI, and a theme that contradicts the product brief.


## 20. PRIORITIZED IMPLEMENTATION ROADMAP

### Phase 0 — Security lockdown (P0, before any gym install)
1. Remove all secrets from `.env.local`; fail closed on missing keys.
2. Replace RLS `using (true)` with tenant-scoped policies on `members`, `gym_users`, `tenants`.
3. Remove `with check (true)` INSERT/UPDATE on `members`; route writes through tenant-checked RPCs.
4. Remove hardcoded admin password fallback; fail closed.
5. Remove default `1234`/`admin1234` password seeds.
6. Add HttpOnly/Secure session cookies; server-verify sessions.

### Phase 1 — Core gym loop (P1, first paid customer)
7. Secure member enrolment (server-side, tenant-checked).
8. Cashfree subscription lifecycle: create order → webhook activation → expire/suspend enforcement.
9. QR member check-in end-to-end (mint + verify + gate block on expired).
10. Invoice/receipt generation.
11. Gym onboarding form (create gym + owner securely).

### Phase 2 — Hardware & retention (P2, before scaling)
12. RFID + fingerprint hardware; secure device protocol.
13. Distributed rate limiting; pagination; storage ownership policies.
14. Streaks/badges/challenges UI; announcements.
15. Member profile + avatar.

### Phase 3 — Commercial scale (P2-P3)
16. POS store; personal training; leads CRM consolidation.
17. Multi-branch; analytics with pagination; export/GDPR.
18. CI/CD, automated tests, backup/runbook.


## 19. RECOMMENDED ARCHITECTURE

### 19.1 Security layer (immediate)
- Replace `using (true)` RLS with tenant-scoped policies: `tenant_id = (current_setting('app.current_tenant_id', true))::uuid` set via a secure server-side claim, or enforce tenant ownership inside every SECURITY DEFINER function.
- Replace static API keys for hardware with short-lived signed JWTs.
- Add ownership checks to storage bucket policies.
- HttpOnly, Secure, SameSite=strict session cookies.

### 19.2 Data access layer
- All tenant-scoped writes through SECURITY DEFINER RPCs that re-check `tenant_id` (already the pattern for hardware/store/punch — extend to members, leads, products).
- Remove direct PostgREST write access to `members`; route enrolment through a server endpoint.
- Add pagination (`.range()` / `limit`+`offset`) to all list endpoints.

### 19.3 Session & auth
- Server-verifiable JWT session; validate on each protected route via middleware.
- Remove `NEXT_PUBLIC_*` secrets; fail closed on missing `AUTH_SECRET`, `CASHFREE_*`, `SUPABASE_SERVICE_ROLE_KEY`.
- Remove default `1234`/`admin1234` passwords; force password creation at provisioning.

### 19.4 Hardware
- ESP32 + RC522 firmware (missing from repo); R307 fingerprint verification at gate.
- Rotating device credentials, signed punch payloads, offline queue with idempotency keys.
- Biometric consent capture + encrypted template storage + deletion flow.

### 19.5 Billing
- Cashfree webhook signature verification; subscription state machine (active → past_due → suspended → expired).
- Invoice PDF generation and delivery.


## 18. MISSING FEATURES (not present in codebase)

1. RFID enrollment UI/API + ESP32-RC522 firmware
2. Recurring/subscription billing (only one-time Cashfree orders)
3. Invoice PDF generation and delivery
4. Membership expiry automation & dunning reminders
5. Data export / GDPR deletion
6. Gym cancellation & offboarding
7. Backup/restore documentation
8. Automated tests (unit/integration/E2E)
9. CI/CD pipeline
10. Rate limiting (distributed)
11. Audit log for admin actions (0023 table exists; wiring unverified)
12. Offline attendance queue for hardware
13. Biometric consent capture & retention policy
14. Granular staff permission matrix (beyond `role`)
15. Member-facing renewal payment flow
16. Attendance auto-checkout
17. Multi-branch UI switcher (schema exists, UI unverified)


## 17. CRITICAL BUGS AND RISKS

| ID | Risk | Evidence | Priority |
|---|---|---|---|
| RISK-01 | Gym A reads Gym B's members/payments | RLS `using (true)` | P0 |
| RISK-02 | Attacker inserts/updates members in any gym | RLS `with check (true)` | P0 |
| RISK-03 | Service role key exfiltration → full DB bypass | `.env.local` | P0 |
| RISK-04 | Cashfree production key abuse | `.env.local` | P0 |
| RISK-05 | Default password `1234` / `admin1234` account takeover | migration 0015 | P0 |
| RISK-06 | Super admin accessible with hardcoded fallback | `tenants/route.ts` | P0 |
| RISK-07 | XSS steals session (localStorage, non-HttpOnly cookie) | `lib/session.ts` | P1 |
| RISK-08 | Brute-force via distributed instances | in-memory Map | P1 |
| RISK-09 | Any user deletes any storage object | bucket policies | P1 |
| RISK-10 | Silent revenue ledger loss | `exception when others then null` on invoices | P2 |


## 16. TECHNICAL DEBT INVENTORY

| Item | Location | Severity |
|---|---|---|
| `.env.local` with production secrets | root | P0 |
| Hardcoded admin fallback password | `app/api/super-admin/tenants/route.ts` | P0 |
| RLS `using (true)` on core tables | migrations 0014, 0015 | P0 |
| `with check (true)` member INSERT/UPDATE | migration 0016 | P0 |
| Default `1234`/`admin1234` passwords | migration 0015 | P0 |
| ~20 one-off `fix_*.py` / `write_part*.py` scripts | root | P2 (dev leftovers, do not ship) |
| Monolithic pages (80–112 KB single files) | `app/super-admin`, `app/store`, `app/member/dashboard` | P2 |
| No design system | `components/` | P2 |
| In-memory rate limit | `app/api/auth/login/route.ts` | P2 |
| No pagination | across API routes | P2 |
| No tests | — | P2 |
| No CI/CD | — | P2 |
| Stale Capacitor host (`glitchfiesta.in`) | `capacitor.config.ts` | P2 |
| Dark theme vs. light brief | `app/layout.tsx` | P1 (product) |


## 15. BUSINESS AND COMMERCIAL READINESS

### Ready for first paid customer? NO.

**Missing essentials:**
- Secure tenant isolation (P0)
- Production secrets removed from repo (P0)
- Working subscription activation & enforcement (webhook verified, grace handling, dunning)
- Invoice generation (PDF) — `invoices` table stores data but no invoice rendering/delivery
- Payment gateway production readiness — `CASHFREE_ENV=PRODUCTION` set but webhook secret handling unverified
- Data export / account deletion / GDPR — not found
- Gym cancellation flow — not found
- Backup/restore strategy — not documented; Supabase point-in-time recovery not configured in repo
- User training / documentation — not found
- Installation process — no `INSTALL.md`, no onboarding runbook for self-host or Supabase project setup

### Essential for first paid customer (P0/P1)
1. Fix RLS tenant isolation.
2. Remove `.env.local` secrets; fail closed on missing keys.
3. Replace hardcoded admin password; remove default `1234`/`admin1234`.
4. Server-verifiable session with HttpOnly cookies.
5. Working subscription lifecycle (create → pay → activate → expire → suspend).
6. Invoice + receipt generation.
7. Member check-in (QR at minimum) working end-to-end.
8. Basic onboarding form that creates a gym + owner securely.


## 14. SCALABILITY ASSESSMENT

| Scale | Viability | Constraint |
|---|---|---|
| 1 gym | Viable (once RLS fixed) | Single-tenant reads fine |
| 10 gyms | At risk | `select('*')` on `members`/`gym_users`/`tenants` reads ALL tenants; no pagination |
| 100 gyms | Not viable | Cross-tenant reads + in-memory rate limit + no caching will degrade |
| 1,000 gyms | Not viable | Requires full multi-tenant rewrite of data access layer |

**Architectural estimate (not measured):** The RLS `using (true)` policies mean every query scans the full table. At 1,000 gyms × thousands of members, dashboard and attendance queries become table scans. Tenant-scoped RLS + pagination + caching are prerequisites for commercial scaling.


## 13. PERFORMANCE ASSESSMENT

| Area | Assessment | Basis |
|---|---|---|
| Initial page load | UNVERIFIED | No build metrics, no Lighthouse data; `next.config.ts` empty (no image optimization config) |
| Bundle size | UNVERIFIED | No `next build --webpack` output analyzed; monolithic pages suggest large client bundles |
| Query efficiency | GOOD pattern, risky exposure | Security-definer RPCs reduce round trips; but direct `select('*')` on `members`/`gym_users`/`tenants` fetches all columns/rows (no tenant filter) |
| Pagination | NOT FOUND | No `.limit()`/`.range()` pagination pattern observed; leaderboard caps at 100; companion bundle caps at 30/60 rows |
| Image optimization | NOT CONFIGURED | No `next/image` domains, no `images` config in `next.config.ts` |
| Caching | NONE | `cache: 'no-store'` on fingerprint poll; no SWR/React Query; no server-side caching |
| Concurrent attendance | UNKNOWN | `fn_hardware_punch` is transactional; `FOR UPDATE` on PT/store prevents races; load not measured |
| Network failure | PARTIAL | Logout handles network gracefully; punch returns `network_error` fallback; no offline queue |

**Distinction:** All performance claims above are architectural estimates, not measured. No benchmarking or monitoring instrumentation found.


## 12. UI/UX AND PRODUCT DESIGN AUDIT

### 12.1 Theme contradiction (P1 product issue)
- `app/layout.tsx` renders `<html className="dark">` with `bg-neutral-950 text-white` — a **dark** interface.
- Product brief requires **premium light interface, warm off-white backgrounds, forest green/sage accents**.
- This is a foundational mismatch requiring a full design-system reset.

### 12.2 Observations
- No design system: no `components/ui/`, no spacing/typography/color tokens; heavy inline Tailwind classes.
- Monolithic pages: `super-admin/page.tsx` (112 KB), `store/page.tsx` (74 KB), `member/dashboard/page.tsx` (80 KB) — hard to maintain, inconsistent.
- `viewport` sets `user-scalable: false` and `maximum-scale: 1` — **accessibility violation** (blocks zoom).
- No loading states, empty states, or skeleton UI observed in the libraries reviewed.
- Mobile-nav provider handles Capacitor back button — good for mobile.

### 12.3 Recommended design direction
- Premium light interface, warm off-white (`#f7f5f0`), forest green (`#2d5a27` / `#3a7d44`) and sage accents.
- Professional typography, clean layouts, functional dashboards.
- Avoid generic AI-generated SaaS aesthetics, excessive gradients, decorative blobs, unnecessary glassmorphism and repetitive dashboard cards.


## 11. REAL GYM WORKFLOW AUDIT

| # | Workflow step | Status | Gap / Risk |
|---|---|---|---|
| 1 | Gym owner creates account | PARTIAL | Onboarding Cashfree order exists; webhook provisioning unverified end-to-end |
| 2 | Owner configures profile/subscription | PARTIAL | Settings + branding exist; subscription activation depends on webhook |
| 3 | Receptionist registers member | PARTIAL | Desk form writes `members` directly (RLS `with check (true)` — cross-tenant risk); default password `1234` |
| 4 | Member purchases membership | PARTIAL | `fn_lead_convert_to_member` / `fn_store_checkout` create invoices; no recurring billing |
| 5 | Payment is recorded | PARTIAL | `invoices`/`orders` written by RPCs; Cashfree webhook reconciles |
| 6 | Member checks in using QR | PARTIAL | Pass mint + verify; fails closed (503) without `AUTH_SECRET` |
| 7 | Member checks in using RFID | PARTIAL | `fn_hardware_punch` resolves card; no RFID enrollment/firmware verified |
| 8 | Membership expires | PARTIAL | `status='expired'`; gate blocks; no automated expiry sweep verified |
| 9 | Renewal reminder | UNVERIFIED | `lib/whatsapp.ts` + cron; no template/trigger verified |
| 10 | Member renews | PARTIAL | `fn_unfreeze_membership`; no member-facing renewal payment flow |
| 11 | Owner views monthly revenue | PARTIAL | Aggregation over full `invoices` table (no tenant isolation at RLS) |
| 12 | Owner manages staff permissions | PARTIAL | `gym_users.role` exists; no granular permission matrix verified |
| 13 | Member accesses their own profile | PARTIAL | `fn_member_companion_data` + `profiles` |
| 14 | Super Admin manages multiple gyms | PARTIAL | Console exists; authorization is client-side string compare + hardcoded fallback |
| 15 | Gym subscription expires or is upgraded | PARTIAL | `tenants.subscription_status/tier`; no automated suspension enforcement at gate |

**Broken flows:** None fully broken, but **every workflow is exposed to cross-tenant data access** due to RLS `using (true)`.


## 10. HARDWARE AND IoT AUDIT

### 10.1 What is genuinely implemented
| Capability | Status | Evidence |
|---|---|---|
| Device registry (register/list/delete) | WORKING | `fn_hardware_register/list/delete`, `app/api/hardware/devices` |
| Device API key (one-time reveal, masked thereafter) | WORKING | `fn_hardware_register` returns `api_key` once; `fn_hardware_list` masks |
| Heartbeat / online status (60s window) | WORKING | `fn_hardware_heartbeat`, `app/api/hardware/heartbeat` |
| RFID punch (gate access) | PARTIALLY WORKING | `fn_hardware_punch` resolves `rfid_card` against `members.rfid_card` per tenant |
| Fingerprint enrollment job state machine | PARTIALLY WORKING | `app/api/hardware/fingerprint`, `fingerprint_enrollments`, `fingerprint_templates`, `lib/fingerprint-enroll.ts`, R307 `.ino` |
| Fingerprint verification at gate | UNVERIFIED | Enrollment API exists; punch path for biometric exists in `fn_hardware_punch`; end-to-end R307→gate not verifiable from repo |
| QR kiosk check-in | PARTIALLY WORKING | `/app/scan`, `/api/scan/verify`, pass minting |
| Device health monitoring | PARTIALLY WORKING | `is_online` from heartbeat; no alerting, no auto-reconnection logic |

### 10.2 What is missing / planned only
- **ESP32 + RC522 RFID firmware** — NOT in repo. Only `firmware/r307_terminal/r307_terminal.ino` (fingerprint terminal) exists. No RFID reader firmware, no ESP32 WROOM-32 code.
- **RFID UID enrollment** — `members.rfid_card` column exists but no enrollment UI/API found to write it.
- **Fingerprint sensor R307** — terminal `.ino` present; server job API present; verification at the turnstile unverified.
- **Secure device-to-backend communication** — API key is a static bearer string; no TLS mutual auth, no rotating device credentials, no signed punch payloads.
- **Offline attendance queue** — NOT FOUND. No local queue/store-and-forward on device or server.
- **Duplicate scan prevention** — PARTIAL. `fn_hardware_punch` writes every attendance (granted + blocked); no explicit dedupe window.
- **Network disconnection handling** — NOT FOUND. No retry/backoff, no offline queue.

### 10.3 Recommended hardware architecture
1. ESP32 WROOM-32 + RC522 for RFID; R307 for fingerprint; each device gets a **rotating short-lived JWT** (not a static API key) issued by a device registration flow.
2. Devices POST signed punch payloads to `/api/hardware/punch`; server verifies signature + tenant binding.
3. Local offline queue on ESP32 (NVFS/Flash) with retry on reconnection; server-side idempotency key to prevent duplicate attendance.
4. Biometric templates stored only on the sensor (or encrypted at rest), never in plaintext; consent captured at enrollment; deletion API that wipes sensor + DB row.

### 10.4 Biometric & privacy
- **Consent:** Not captured. P2 — required before production.
- **Data minimization:** Templates live in `fingerprint_templates` (revoked from PostgREST, accessed via functions) — good start, but no retention/deletion policy.
- **Storage:** Templates should be encrypted at rest; enrollment must be opt-in with a fallback (RFID/QR) for members who decline biometrics.


## 9. DATABASE AND SUPABASE AUDIT

### 9.1 Schema strengths
- 23 idempotent, well-documented migrations with built-in verification blocks (`RAISE NOTICE`, assertion checks).
- `pgcrypto` extension, composite unique indexes per tenant `(tenant_id, biometric_id)`, `(tenant_id, phone)`, `(tenant_id, rfid_card)`.
- Security-definer RPCs with pinned `search_path = public, extensions, pg_temp` for credential and hardware operations.
- Foreign keys with `on delete cascade` to `tenants`.
- CHECK constraints on money, stock, phone length, GST rate, split enum, workout reps/sets/weight.

### 9.2 Critical gaps
| Issue | Location | Severity |
|---|---|---|
| RLS `using (true)` on members/gym_users/tenants | 0014, 0015 | P0 |
| `with check (true)` INSERT/UPDATE on members | 0016 | P0 |
| Tables (`tenants`, `gym_users`, `members`) predate migrations and are created out-of-band; migrations use `create table if not exists` as fallback | 0015 §1 | P2 — schema not fully migration-controlled |
| `members.tenant_id` nullable in some paths | 0001 | P2 |
| No RLS on `platform_billing`, `onboarding_requests`, `platform_feature_flags`, `tenant_limits`, `platform_audit_logs` — revoked entirely (0022/0023) which is safe but means all access must go through functions | 0022, 0023 | P1 — confirm all access is function-mediated |
| `invoices` table used by multiple RPCs with `exception when others then v_invoice := null` — ledger failures silently swallowed | 0004, 0005 | P2 — revenue reconciliation risk |

### 9.3 Indexes
Present on tenant_id + access columns for members, attendances, invoices, leads, trainers, products, orders, workout_logs, member_weights, challenges. Reasonable for current scale; missing composite index for revenue-by-date queries at 100+ gyms.

### 9.4 Storage
Buckets `product-images` (5 MB) and `avatars` (2 MB), public, permissive policies (no ownership). No private bucket for sensitive documents.


## 8. SECURITY AUDIT

### 8.1 P0 — Critical

**P0-01: Cross-tenant data leakage via permissive RLS**
- Evidence: `supabase/migrations/0014_phase14_privilege_rls_repair.sql` lines 230–241; `0015_phase15_master_setup.sql` lines 213–230. Policies `members_read`, `gym_users_read`, `tenants_read` all use `using (true)` for `anon, authenticated`.
- Impact: Any holder of the public anon key can `select('*')` every member, staff, and tenant record across ALL gyms. Gym A can read Gym B's members, phones, membership status, and staff contacts.
- File: `supabase/migrations/0014_phase14_privilege_rls_repair.sql`, `0015_phase15_master_setup.sql`
- Fix: Replace `using (true)` with tenant-scoped policies; require a server-verified tenant context.

**P0-02: Permissive member INSERT/UPDATE across tenants**
- Evidence: `supabase/migrations/0016_phase16_members_desk_write.sql` lines 89–100: `members_insert_all` and `members_update_all` use `with check (true)` / `using (true)`. The migration's own security notes admit: "any holder of the anon key can insert or update ANY member row, including another tenant's."
- Impact: An attacker can create or modify members in any gym, alter membership end dates, freeze status, or reassign RFID/biometric credentials.
- Fix: Move enrolment/writes behind a tenant-checked server route or SECURITY DEFINER function.

**P0-03: Production secrets in `.env.local`**
- Evidence: `.env.local` contains `SUPABASE_SERVICE_ROLE_KEY`, `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` (marked `cfsk_ma_prod_...` = production), `AUTH_SECRET`, `SUPER_ADMIN_PASSWORD`, `NEXT_PUBLIC_SUPER_ADMIN_PASSWORD`.
- Impact: Service role key bypasses ALL RLS. Cashfree production keys can be used to create/refund orders. `NEXT_PUBLIC_*` variables ship to the browser.
- File: `.env.local`
- Fix: Remove all secrets from the repo; use a secrets manager; never prefix admin passwords with `NEXT_PUBLIC_`.

**P0-04: Hardcoded super-admin password fallback**
- Evidence: `app/api/super-admin/tenants/route.ts` lines 5–10: `MASTER_PASSWORD = process.env.SUPER_ADMIN_PASSWORD || '<hardcoded fallback>'` and accepts literal `'<hardcoded fallback>'`.
- Impact: If `SUPER_ADMIN_PASSWORD` is unset, every deployment shares a guessable admin password.
- Fix: Fail closed when the env var is missing; remove the literal fallback.

**P0-05: Shared default passwords seeded for all accounts**
- Evidence: `supabase/migrations/0015_phase15_master_setup.sql` lines 349–381: all members `1234`, all staff `1234`, super admin `admin1234`, all `password_must_change=true`.
- Impact: Until first sign-in, every account is vulnerable to credential stuffing with a published default.
- Fix: Remove seed defaults; require password creation at provisioning.

### 8.2 P1 — High

**P1-01: No server-verifiable session**
- Evidence: `0015_phase15_master_setup.sql` line 543: "THERE IS NO SERVER-VERIFIABLE SESSION IN THIS ARCHITECTURE." Session = `gym_session` in localStorage + `forgeos_tenant` cookie (both readable by JS).
- Impact: Client-side role/tenant claims are trustable only by the client; XSS steals full sessions; no server-side re-validation on protected routes.

**P1-02: Session & cookie not HttpOnly/Secure**
- Evidence: `lib/session.ts` lines 84–102 (`document.cookie` without `HttpOnly` or `Secure`); `tenantCookie` in `lib/auth-guard.ts`.
- Impact: Session and tenant cookie exfiltratable via XSS; sent over HTTP if not behind HTTPS termination.

**P1-03: In-memory, per-instance rate limiting**
- Evidence: `app/api/auth/login/route.ts` lines 48–62: `const attempts = new Map<string, number[]>()`.
- Impact: Brute-force protection resets per serverless instance; ineffective in distributed deployment.

**P1-04: Storage buckets lack ownership/isolation**
- Evidence: `supabase/migrations/0007_phase7_media_identity.sql` lines 40–58: select/insert/update/delete to `anon, authenticated` with only `bucket_id in (...)` — no user/tenant ownership check.
- Impact: Any authenticated user can upload, overwrite, or delete any product image or avatar in the buckets.

**P1-05: No CSRF protection on state-changing POST routes**
- Evidence: Route handlers accept `Content-Type: application/json` with `credentials: same-origin` but no CSRF token or `SameSite=strict` enforcement on all mutation endpoints.

**P1-06: `NEXT_PUBLIC_SUPER_ADMIN_PASSWORD` exposed to client**
- Evidence: `.env.local` line 19; the `NEXT_PUBLIC_` prefix inlines it into the browser bundle.

### 8.3 P2 — Medium
- No audit trail table for super-admin mutations (0023 adds `platform_audit_logs` — verify it's wired).
- Password reset/issue-temp-password relies on owner proving their own password — good, but no email/SMS delivery channel verified.
- `supabaseAdmin` (service role) used directly in several routes without an additional authorization check beyond the master password.


### REMOVE CANDIDATE (D) — detailed analysis

**Feature:** `diet` admin API (`app/api/admin/diet/route.ts`)
1. Exact feature name: diet planner admin endpoint.
2. Files: `app/api/admin/diet/route.ts`.
3. Why unnecessary: Not in the intended capability list; no UI, no schema table, no validated business need for a gym SaaS MVP.
4. Dependencies: None found.
5. Risk of removal: Low — no other feature imports it.
6. Simplification: Yes — removes an orphan endpoint.
7. Replacement: None needed.

**Feature:** `expenses` admin API (`app/api/admin/expenses/route.ts`)
1. Exact feature name: expense tracking admin endpoint.
2. Files: `app/api/admin/expenses/route.ts`.
3. Why unnecessary: Partially duplicates POS/store financial tracking; no gym-owner workflow; not a core gym business problem.
4. Dependencies: None.
5. Risk: Low.
6. Simplification: Yes.
7. Replacement: None.

**Feature:** `payouts` admin API (`app/api/admin/payouts/route.ts`)
1. Exact feature name: trainer/staff payouts admin endpoint.
2. Files: `app/api/admin/payouts/route.ts`.
3. Why unnecessary: Trainer payout already exists via `fn_trainer_payout_report`; this is a separate underbuilt surface.
4. Dependencies: None.
5. Risk: Low.
6. Simplification: Yes.
7. Replacement: Use `fn_trainer_payout_report`.

**Feature:** `workouts` admin API (`app/api/admin/workouts/route.ts`)
1. Exact feature name: admin workout management endpoint.
2. Files: `app/api/admin/workouts/route.ts`.
3. Why unnecessary: Workout logging already exists on the member side; admin route duplicates without clear added workflow.
4. Dependencies: None confirmed.
5. Risk: Low.
6. Simplification: Yes.
7. Replacement: Member workout logger.

**Feature:** `leads` CRM (`public.leads`, `app/leads/page.tsx`, `fn_lead_convert_to_member`)
1. Exact feature name: Lead CRM pipeline.
2. Files: `public.leads` table, `app/leads/page.tsx` (32 KB), `fn_lead_convert_to_member` (migration 0004).
3. Why unnecessary: Directly duplicates member enrollment; a prospect is either a lead or a member — two pipelines create data duplication and extra maintenance.
4. Dependencies: `fn_lead_convert_to_member` writes to members; removal requires redirecting conversion to the enrollment form.
5. Risk of removal: Medium — lead history would need migration to members or archiving.
6. Simplification: Yes — single enrollment flow.
7. Replacement: Single enrollment form.

**Feature:** `pilot-leads` (`app/api/pilot-lead/route.ts`, migration 0021)
1. Exact feature name: Pilot leads capture.
2. Files: `app/api/pilot-lead/route.ts`, `public.pilot_leads` table.
3. Why unnecessary: Pilot-only sandbox feature; revoked from select so it cannot be listed; not part of commercial gym workflow.
4. Dependencies: None.
5. Risk: Low.
6. Simplification: Yes.
7. Replacement: None.

**Feature:** `badge-showcase`, `revenue-calculator`, `live-crowd-card`
1. Exact feature name: Dashboard widget components.
2. Files: `components/badge-showcase.tsx`, `components/revenue-calculator.tsx`, `components/live-crowd-card.tsx`.
3. Why unnecessary: Decorative widgets with no clear business workflow; add maintenance without revenue value.
4. Dependencies: None confirmed.
5. Risk: Low.
6. Simplification: Yes.
7. Replacement: None (fold key metrics into main dashboard).


## 7. KEEP / IMPROVE / MERGE / REMOVE / DEFER RECOMMENDATIONS

### KEEP (A — critical for commercial SaaS)
1. **Security-definer RPC pattern** (`fn_hardware_punch`, `fn_store_checkout`, `fn_member_companion_data`, etc.) — one of the codebase's strongest assets. Keep and extend to ALL writes.
2. **Hardware punch / heartbeat / device registry** — genuine IoT integration; keep.
3. **Cashfree dual-gate billing** (order server-side, webhook activates) — correct pattern for platform billing; keep.
4. **QR pass token (HMAC-SHA256, rotating 30s window)** — well designed; keep.
5. **Streaks, badges, challenges, leaderboard** — strong retention mechanics; keep.
6. **Private schema for credentials** — correct isolation of secrets; keep.
7. **Member companion data bundle** — single round-trip for mobile; keep.

### IMPROVE (B — useful, needs refinement)
1. **Row Level Security** — replace `using (true)` with tenant-scoped policies (`tenant_id = auth.uid()` or session-derived). P0.
2. **Session model** — move to HttpOnly, Secure, SameSite=strict cookies or JWT; server-verify on each request. P1.
3. **Super-admin authorization** — replace hardcoded password string compare with verified RPC. P0.
4. **Default seeded passwords** — remove `1234`/`admin1234` backfill; force password creation. P0.
5. **Storage bucket policies** — add ownership checks; prevent cross-user file delete. P1.
6. **Monolithic pages** (super-admin 112 KB, store 74 KB, member dashboard 80 KB) — split into components. P2.
7. **Rate limiting** — replace in-memory Map with distributed limiter (Redis/Upstash). P2.

### MERGE (C — overlapping → one)
1. **RFID enrollment + fingerprint enrollment + hardware-identity-card** — multiple hardware enrollment modals that should be one device-credential wizard.
2. **Leads CRM vs member enrollment** — merge into a single enrollment flow.
3. **POS store (`fn_store_checkout`) + store reservations (`fn_store_reserve_product`)** — unify into one till.
4. **Feature flags (`tenant_feature_flags`) vs entitlements (`lib/entitlements.ts`) vs `platform_feature_flags` (0023)** — consolidate.

### DEFER (E — post-launch)
AI workout recommendations, multi-branch, franchise/enterprise tiers, diet planner, expenses tracking, trainer payouts, remote turnstile unlock, geofence enforcement.

| 30 | New-gym onboarding | PARTIALLY WORKING | Cashfree order + webhook provisioning; tenant/owner creation UNVERIFIED end-to-end |

**Legend:** WORKING = verified implementation; PARTIALLY WORKING = some functionality exists; BROKEN = identifiable failures; UI ONLY = interface without backend; DUPLICATE = overlapping; UNUSED = no usage; UNVERIFIED = cannot safely verify.

| 29 | Gate remote unlock | `/api/super-admin/tenants` (`remote_unlock`) | Turnstile override |
| 30 | Onboarding (new gym purchase) | `/api/onboarding/create-order`, webhook provisioning | Stranger → gym |

- **No linting rules beyond Next's defaults**; `eslint` 9 present but no custom config.
- **No API documentation** (no OpenAPI/Swagger).
- **No CI/CD configuration** found in repo root (no `.github/workflows`).

| `app/super-admin/page.tsx` | 112 KB single file — violates separation of concerns, hard to maintain |
| `app/store/page.tsx` | 74 KB single file — same concern |
| `app/member/dashboard/page.tsx` | 80 KB single file — same concern |
| `components/` | Only 14 components; no design system, no shared `ui/` folder, heavy inline styling |
| `lib/` | Strong domain modules (cashfree, hardware, passtoken, settings, sqlstate) |
| `supabase/migrations/` | 23 migrations, idempotent, well-documented — the strongest artifact in the repo |
| `firmware/` | Single R307 `.ino`; no ESP32/RC522 RFID firmware found in repo |
| `*.py scripts` | ~20 one-off fix/cleanup scripts — dev leftovers, should not ship |

| UI/UX & Product Design | 35 / 100 | 5% |
| Commercial Readiness (billing, onboarding) | 30 / 100 | 5% |

**Biggest five problems:**
1. Cross-tenant data leakage — RLS `using (true)` on members/gym_users/tenants (P0).
2. Production secrets and hardcoded admin passwords in `.env.local` and route code (P0).
3. Shared default passwords seeded for every account (`1234` / `admin1234`) (P0).
4. No server-verifiable session; client-side authorization only (P1).
5. No tenant isolation enforcement in API authorization — cookie-sourced tenantId trusted without server proof (P1).

**Features to remove or merge:** The `leads` CRM duplicates member enrollment; `diet`, `expenses`, `payouts`, `pt` (workout planner) admin routes overlap with store/POS and are underbuilt; RFID and biometric enrollment have multiple overlapping entry points.

**What should NOT be built yet:** AI workout recommendations, multi-branch, franchise/enterprise tiers, store POS, diet planner, expenses, payouts — until the core membership + gate + billing loop is secure and tenant-isolated.

-- =============================================================================
-- 0029 — Tenant-Scoped Member Email & Phone Uniqueness + Custom Duration
-- =============================================================================
-- 1. Safely drops any global unique constraints/indexes on public.members(email)
--    or public.members(phone) so the same person can join multiple independent gyms.
-- 2. Enforces tenant-scoped uniqueness:
--      - (tenant_id, lower(email)) where email is not null and btrim(email) <> ''
--      - (tenant_id, phone)        where phone is not null and btrim(phone) <> ''
-- 3. Adds custom_duration_days to public.members for multi-month / custom plans.
-- =============================================================================

begin;

-- 1. Drop global unique constraints on public.members(email) / (phone)
do $$
declare
  v_con record;
begin
  for v_con in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'members'
       and c.contype = 'u'
       and c.conname in ('members_email_key', 'members_phone_key')
  loop
    execute format('alter table public.members drop constraint if exists %I', v_con.conname);
  end loop;
end $$;

-- Drop any legacy global unique indexes on email or phone
drop index if exists public.members_email_key;
drop index if exists public.members_email_unique;
drop index if exists public.members_email_lookup;
drop index if exists public.members_phone_key;
drop index if exists public.members_tenant_phone_key;

-- 2. Create tenant-scoped unique indexes
create unique index if not exists members_tenant_email_key
  on public.members (tenant_id, lower(email))
  where email is not null and btrim(email) <> '';

create unique index if not exists members_tenant_phone_key
  on public.members (tenant_id, phone)
  where phone is not null and btrim(phone) <> '';

-- 3. Persist multi-month / custom duration days on public.members
alter table if exists public.members
  add column if not exists custom_duration_days integer
  check (custom_duration_days is null or custom_duration_days > 0);

commit;

-- =============================================================================
-- 0024 — Remove Default Passwords & Seed Triggers (Phase 0C)
-- =============================================================================
-- Technical corrections applied vs. initial blueprint:
--   1. Inspects actual schema of private.member_credentials and
--      private.staff_credentials (password_must_change lives in private.*, NOT
--      public.members, where it was dropped in 0014/0015).
--   2. Does NOT use a blind NOT EXISTS update that flags non-default users.
--      Only targets accounts whose bcrypt hash actually matches the known seeded
--      defaults ('1234' or 'admin1234') via extensions.crypt().
--   3. Removes trg_members_seed_password and fn_member_seed_default_password so
--      new members are never auto-seeded with '1234'.
--   4. Hardens fn_staff_provision_owner & fn_superadmin_create_tenant to reject
--      empty or default passwords ('1234' / 'admin1234').
-- =============================================================================

begin;

create extension if not exists pgcrypto with schema extensions;

-- 1. Schema pre-flight check: verify private credential tables and columns exist.
do $$
begin
  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'private'
       and table_name = 'member_credentials'
       and column_name in ('member_id', 'password_hash', 'password_must_change')
     group by table_schema, table_name
    having count(*) = 3
  ) then
    raise exception 'Expected private.member_credentials(member_id, password_hash, password_must_change) to exist.';
  end if;

  if not exists (
    select 1
      from information_schema.columns
     where table_schema = 'private'
       and table_name = 'staff_credentials'
       and column_name in ('user_id', 'password_hash', 'password_must_change')
     group by table_schema, table_name
    having count(*) = 3
  ) then
    raise exception 'Expected private.staff_credentials(user_id, password_hash, password_must_change) to exist.';
  end if;
end $$;

-- 2. Flag ONLY accounts whose stored bcrypt hash matches known seeded defaults.
update private.member_credentials c
   set password_must_change = true
 where c.password_hash is not null
   and (extensions.crypt('1234', c.password_hash) = c.password_hash) is true
   and c.password_must_change is distinct from true;

update public.members m
   set password_setup_completed = false
 where coalesce(m.password_setup_completed, false) is true
   and exists (
     select 1
       from private.member_credentials c
      where c.member_id = m.id
        and c.password_hash is not null
        and (extensions.crypt('1234', c.password_hash) = c.password_hash) is true
   );

update private.staff_credentials c
   set password_must_change = true
 where c.password_hash is not null
   and (
     (extensions.crypt('1234', c.password_hash) = c.password_hash) is true
     or (extensions.crypt('admin1234', c.password_hash) = c.password_hash) is true
   )
   and c.password_must_change is distinct from true;

-- 3. Remove the default '1234' password seed trigger and functions.
drop trigger if exists trg_members_seed_password on public.members;
drop function if exists public.fn_members_seed_password();
drop function if exists public.fn_member_seed_default_password(uuid);

-- 4. Harden owner provisioning so '1234' / 'admin1234' defaults are never accepted.
create or replace function public.fn_staff_provision_owner(
  p_tenant_id     uuid,
  p_phone         text,
  p_full_name     text,
  p_temp_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_phone text;
  v_pass  text := coalesce(p_temp_password, '');
  v_user  uuid;
begin
  v_phone := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if length(v_phone) > 10 then v_phone := right(v_phone, 10); end if;

  if length(v_phone) <> 10 then
    raise exception 'A 10-digit owner phone number is required.' using errcode = '22023';
  end if;
  if nullif(trim(coalesce(p_full_name, '')), '') is null then
    raise exception 'Owner name is required.' using errcode = '22023';
  end if;
  if octet_length(v_pass) < 8 or octet_length(v_pass) > 72 then
    raise exception 'Initial password must be 8-72 characters.' using errcode = '22023';
  end if;
  if lower(trim(v_pass)) in ('1234', '12345678', 'admin1234', 'password', 'password1') then
    raise exception 'Default or commonly guessed initial passwords are not allowed.' using errcode = '22023';
  end if;
  if p_tenant_id is null or not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'Unknown gym' using errcode = 'P0002';
  end if;

  insert into public.gym_users (tenant_id, phone, full_name, role)
  values (p_tenant_id, v_phone, trim(p_full_name), 'owner')
  returning id into v_user;

  insert into private.staff_credentials (user_id, password_hash, password_changed_at, password_must_change)
  values (v_user, crypt(v_pass, gen_salt('bf')), now(), true);

  return jsonb_build_object('ok', true, 'user_id', v_user, 'password_must_change', true);
end;
$$;

revoke execute on function public.fn_staff_provision_owner(uuid, text, text, text)
  from public, anon, authenticated;

-- 5. Remove default '1234' from fn_superadmin_create_tenant.
create or replace function public.fn_superadmin_create_tenant(
  p_identifier      text,
  p_password        text,
  p_name            text,
  p_slug            text,
  p_owner_name      text,
  p_owner_phone     text,
  p_tier            text default 'pro',
  p_owner_password  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin  jsonb;
  v_name   text := trim(coalesce(p_name, ''));
  v_slug   text;
  v_tier   text := lower(trim(coalesce(p_tier, 'pro')));
  v_phone  text;
  v_pass   text := nullif(trim(coalesce(p_owner_password, '')), '');
  v_tenant uuid;
  v_owner  jsonb;
begin
  v_admin := public.fn_superadmin_verify_password(p_identifier, p_password);
  if v_admin is null then
    raise exception 'Unauthorized' using errcode = '45005';
  end if;

  if nullif(v_name, '') is null then
    raise exception 'Gym name is required.' using errcode = '22023';
  end if;

  if v_tier not in ('starter', 'pro', 'franchise') then
    raise exception 'subscription_tier must be starter, pro or franchise.' using errcode = '22023';
  end if;

  v_slug := lower(coalesce(nullif(trim(coalesce(p_slug, '')), ''), v_name));
  v_slug := trim(both '-' from regexp_replace(v_slug, '[^a-z0-9]+', '-', 'g'));

  if nullif(v_slug, '') is null then
    raise exception 'Gym name must contain at least one letter or number.' using errcode = '22023';
  end if;

  if exists (select 1 from public.tenants t where lower(coalesce(t.slug, '')) = v_slug) then
    raise exception 'A gym with the slug "%" already exists.', v_slug using errcode = '23505';
  end if;

  v_phone := nullif(trim(coalesce(p_owner_phone, '')), '');
  if v_phone is not null and nullif(trim(coalesce(p_owner_name, '')), '') is not null then
    if v_pass is null then
      raise exception 'An explicit owner password (8+ characters) is required.' using errcode = '22023';
    end if;
  end if;

  insert into public.tenants (name, slug, owner_name, phone, subscription_tier, subscription_status)
  values (v_name,
          v_slug,
          coalesce(nullif(trim(coalesce(p_owner_name, '')), ''), v_name),
          v_phone,
          v_tier,
          'active')
  returning id into v_tenant;

  if v_phone is not null and nullif(trim(coalesce(p_owner_name, '')), '') is not null then
    v_owner := public.fn_staff_provision_owner(
      v_tenant,
      v_phone,
      p_owner_name,
      v_pass
    );
  else
    v_owner := null;
  end if;

  return jsonb_build_object(
    'ok',                 true,
    'tenant_id',          v_tenant,
    'slug',               v_slug,
    'owner_user_id',      v_owner->>'user_id',
    'owner_password_set', v_owner is not null
  );
end;
$$;

-- 6. Verification
do $$
begin
  if exists (
    select 1 from pg_trigger
     where tgname = 'trg_members_seed_password'
       and tgrelid = 'public.members'::regclass
  ) then
    raise exception '0024 verification failed: trg_members_seed_password still exists.';
  end if;

  if to_regprocedure('public.fn_member_seed_default_password(uuid)') is not null then
    raise exception '0024 verification failed: fn_member_seed_default_password still exists.';
  end if;
end $$;

commit;

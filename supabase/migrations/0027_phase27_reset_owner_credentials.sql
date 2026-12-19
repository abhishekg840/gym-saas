-- =============================================================================
-- 0027 — Safe Owner Credential Reset & Idempotent Provisioning (Phase 27)
-- =============================================================================
-- Fixes `duplicate key value violates unique constraint "gym_users_phone_key"`
-- when resetting credentials for an existing gym owner via /super-admin.
--
-- 1. Adds `fn_staff_reset_owner_password(p_tenant_id, p_temp_password)` which
--    finds the existing `gym_users` owner row for that tenant (or provisions one
--    if missing) and upserts `private.staff_credentials` (`on conflict (user_id)`).
-- 2. Updates `fn_staff_provision_owner` so re-provisioning the same phone within
--    the same tenant updates `private.staff_credentials` cleanly instead of
--    failing on `gym_users_phone_key`, while rejecting cross-tenant phone reuse.
-- =============================================================================

begin;

create or replace function public.fn_staff_reset_owner_password(
  p_tenant_id     uuid,
  p_temp_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_pass       text := coalesce(p_temp_password, '');
  v_user       uuid;
  v_phone      text;
  v_owner_name text;
begin
  if p_tenant_id is null then
    raise exception 'tenant_id is required.' using errcode = '22023';
  end if;

  if octet_length(v_pass) < 8 or octet_length(v_pass) > 72 then
    raise exception 'Password must be 8-72 characters.' using errcode = '22023';
  end if;

  if lower(trim(v_pass)) in ('1234', '12345678', 'admin1234', 'password', 'password1') then
    raise exception 'Default or commonly guessed passwords are not allowed.' using errcode = '22023';
  end if;

  select
    regexp_replace(coalesce(t.phone, ''), '[^0-9]', '', 'g'),
    coalesce(nullif(trim(coalesce(t.owner_name, '')), ''), t.name)
  into v_phone, v_owner_name
  from public.tenants t
  where t.id = p_tenant_id;

  if not found then
    raise exception 'Unknown gym' using errcode = 'P0002';
  end if;

  if length(v_phone) > 10 then
    v_phone := right(v_phone, 10);
  end if;

  -- 1. Prefer an existing owner row belonging to this tenant.
  select u.id
    into v_user
    from public.gym_users u
   where u.tenant_id = p_tenant_id
     and u.role = 'owner'
   order by u.created_at asc
   limit 1;

  -- 2. Fallback: match by normalized phone ONLY within the same tenant.
  if v_user is null and length(v_phone) = 10 then
    select u.id
      into v_user
      from public.gym_users u
     where u.tenant_id = p_tenant_id
       and regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') like '%' || v_phone
     order by u.created_at asc
     limit 1;
  end if;

  -- 3. Provision a new owner row only if none exists for this gym yet.
  if v_user is null then
    if length(v_phone) <> 10 then
      raise exception 'A 10-digit owner phone number is required on this gym before resetting credentials.' using errcode = '22023';
    end if;

    if exists (select 1 from public.gym_users u where u.phone = v_phone and u.tenant_id <> p_tenant_id) then
      raise exception 'Owner phone number is already registered to another gym.' using errcode = '23505';
    end if;

    insert into public.gym_users (tenant_id, phone, full_name, role)
    values (p_tenant_id, v_phone, v_owner_name, 'owner')
    returning id into v_user;
  end if;

  insert into private.staff_credentials (user_id, password_hash, password_changed_at, password_must_change)
  values (v_user, crypt(v_pass, gen_salt('bf')), now(), true)
  on conflict (user_id) do update
     set password_hash        = excluded.password_hash,
         password_changed_at  = excluded.password_changed_at,
         password_must_change = true;

  return jsonb_build_object('ok', true, 'user_id', v_user, 'password_must_change', true);
end;
$$;

revoke execute on function public.fn_staff_reset_owner_password(uuid, text)
  from public, anon, authenticated;
grant execute on function public.fn_staff_reset_owner_password(uuid, text)
  to service_role;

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
  v_existing_tenant uuid;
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

  select u.id, u.tenant_id
    into v_user, v_existing_tenant
    from public.gym_users u
   where u.phone = v_phone
   limit 1;

  if v_user is not null then
    if v_existing_tenant <> p_tenant_id then
      raise exception 'Phone number is already registered to another gym.' using errcode = '23505';
    end if;
  else
    insert into public.gym_users (tenant_id, phone, full_name, role)
    values (p_tenant_id, v_phone, trim(p_full_name), 'owner')
    returning id into v_user;
  end if;

  insert into private.staff_credentials (user_id, password_hash, password_changed_at, password_must_change)
  values (v_user, crypt(v_pass, gen_salt('bf')), now(), true)
  on conflict (user_id) do update
     set password_hash        = excluded.password_hash,
         password_changed_at  = excluded.password_changed_at,
         password_must_change = true;

  return jsonb_build_object('ok', true, 'user_id', v_user, 'password_must_change', true);
end;
$$;

revoke execute on function public.fn_staff_provision_owner(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.fn_staff_provision_owner(uuid, text, text, text)
  to service_role;

commit;

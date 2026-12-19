-- =============================================================================
-- 0028 — Member Profile, Custom Fees, Private KYC Storage & Temp Password RPC
-- =============================================================================
-- Note: 0027_phase27_reset_owner_credentials.sql already occupies the 0027 slot,
-- so this migration uses 0028 to preserve strict migration ordering.
--
-- 1. Adds nullable profile, KYC, and custom-fee override columns to public.members.
-- 2. Ensures private.member_credentials has password_must_change boolean default true.
-- 3. Creates private storage bucket `member-kyc` (public = false) with strict
--    tenant_<tenant_id>/... RLS and zero anon policies.
-- 4. Adds SECURITY DEFINER RPC `fn_member_set_temp_password(uuid, uuid, text)`
--    (service_role only) for secure 8+ char temporary password provisioning/reset.
-- =============================================================================

begin;

-- 1. Extended member profile & custom fee columns
alter table if exists public.members
  add column if not exists date_of_birth     date,
  add column if not exists age               integer check (age is null or (age >= 5 and age <= 120)),
  add column if not exists gender            text check (gender is null or gender in ('male', 'female', 'other')),
  add column if not exists profession        text,
  add column if not exists photo_url         text,
  add column if not exists aadhaar_photo_url text,
  add column if not exists custom_fee_amount numeric(10,2) check (custom_fee_amount is null or custom_fee_amount >= 0),
  add column if not exists custom_plan_label text;

-- 2. Ensure private.member_credentials.password_must_change exists
do $$
begin
  if to_regclass('private.member_credentials') is not null then
    alter table private.member_credentials
      add column if not exists password_must_change boolean not null default true;
  end if;
end $$;

-- 3. Private KYC bucket (`member-kyc`) — never public, strict tenant_<id>/ prefix
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'member-kyc',
  'member-kyc',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "member_kyc_tenant_select" on storage.objects;
drop policy if exists "member_kyc_tenant_insert" on storage.objects;
drop policy if exists "member_kyc_tenant_update" on storage.objects;
drop policy if exists "member_kyc_tenant_delete" on storage.objects;

create policy "member_kyc_tenant_select"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'member-kyc'
    and (auth.jwt() ->> 'tenant_id') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

create policy "member_kyc_tenant_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'member-kyc'
    and (auth.jwt() ->> 'tenant_id') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

create policy "member_kyc_tenant_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'member-kyc'
    and (auth.jwt() ->> 'tenant_id') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  )
  with check (
    bucket_id = 'member-kyc'
    and (auth.jwt() ->> 'tenant_id') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

create policy "member_kyc_tenant_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'member-kyc'
    and (auth.jwt() ->> 'tenant_id') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

-- 4. Server-only RPC for setting/resetting a member's 8+ char temporary password
create or replace function public.fn_member_set_temp_password(
  p_tenant_id     uuid,
  p_member_id     uuid,
  p_temp_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_pass text := coalesce(p_temp_password, '');
begin
  if p_tenant_id is null or p_member_id is null then
    raise exception 'tenant_id and member_id are required.' using errcode = '22023';
  end if;

  if octet_length(v_pass) < 8 or octet_length(v_pass) > 72 then
    raise exception 'Temporary password must be 8-72 characters.' using errcode = '22023';
  end if;

  if lower(trim(v_pass)) in ('1234', '12345678', 'admin1234', 'password', 'password1') then
    raise exception 'Default or commonly guessed passwords are not allowed.' using errcode = '22023';
  end if;

  if not exists (
    select 1
      from public.members m
     where m.id = p_member_id
       and m.tenant_id = p_tenant_id
  ) then
    raise exception 'Member not found in this gym.' using errcode = 'P0002';
  end if;

  insert into private.member_credentials (member_id, password_hash, password_changed_at, password_must_change)
  values (p_member_id, crypt(v_pass, gen_salt('bf')), now(), true)
  on conflict (member_id) do update
     set password_hash        = excluded.password_hash,
         password_changed_at  = excluded.password_changed_at,
         password_must_change = true;

  update public.members
     set password_setup_completed = false
   where id = p_member_id
     and tenant_id = p_tenant_id;

  return jsonb_build_object('ok', true, 'member_id', p_member_id, 'password_must_change', true);
end;
$$;

revoke execute on function public.fn_member_set_temp_password(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fn_member_set_temp_password(uuid, uuid, text)
  to service_role;

commit;

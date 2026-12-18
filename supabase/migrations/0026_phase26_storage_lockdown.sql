-- =============================================================================
-- 0026 — Storage Bucket Lockdown (Phase 0C)
-- =============================================================================
-- Technical corrections applied vs. initial blueprint:
--   1. Standardizes on exact prefix convention: `tenant_<tenant_id>/...`
--      matching lib/identity.ts, app/store/page.tsx, and /api/storage/upload.
--   2. Uses (storage.foldername(name))[1] = 'tenant_' || v_tenant_id::text
--      instead of bare current_setting('app.tenant_id', true).
--   3. Removes ALL permissive `anon` INSERT/UPDATE/DELETE policies on
--      storage.objects (`media insert`, `media update`, `media delete`,
--      `gym_logos_insert`, `gym_logos_update`, `gym_logos_delete`).
--   4. Restricts authenticated writes/updates/deletes strictly to the owning
--      tenant's `tenant_<tenant_id>/` folder (with server-verified uploads
--      routed through /api/storage/upload via service_role).
-- =============================================================================

begin;

-- 1. Ensure buckets enforce 5 MB cap and image MIME allowlist.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('product-images', 'product-images', true, 5242880,
     array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']),
  ('avatars', 'avatars', true, 5242880,
     array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']),
  ('gym-logos', 'gym-logos', true, 5242880,
     array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 2. Drop all legacy permissive storage policies.
drop policy if exists "media public read"          on storage.objects;
drop policy if exists "media insert"               on storage.objects;
drop policy if exists "media update"               on storage.objects;
drop policy if exists "media delete"               on storage.objects;
drop policy if exists "media tenant scoped read"   on storage.objects;
drop policy if exists "media tenant scoped insert" on storage.objects;
drop policy if exists "media tenant scoped update" on storage.objects;
drop policy if exists "media tenant scoped delete" on storage.objects;
drop policy if exists gym_logos_public_read        on storage.objects;
drop policy if exists gym_logos_insert             on storage.objects;
drop policy if exists gym_logos_update             on storage.objects;
drop policy if exists gym_logos_delete             on storage.objects;

-- 3. Public read ONLY for image buckets (assets are served via public <img> URLs).
create policy "media public read"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id in ('product-images', 'avatars', 'gym-logos'));

-- 4. Tenant-scoped INSERT / UPDATE / DELETE for authenticated JWT callers only.
--    No `anon` write policies exist: browser uploads go through
--    POST /api/storage/upload (which verifies vyroniq_session and enforces the
--    exact `tenant_<tenant_id>/` prefix before calling service_role).
create policy "media tenant scoped insert"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id in ('product-images', 'avatars', 'gym-logos')
    and nullif(auth.jwt() ->> 'tenant_id', '') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

create policy "media tenant scoped update"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id in ('product-images', 'avatars', 'gym-logos')
    and nullif(auth.jwt() ->> 'tenant_id', '') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  )
  with check (
    bucket_id in ('product-images', 'avatars', 'gym-logos')
    and nullif(auth.jwt() ->> 'tenant_id', '') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

create policy "media tenant scoped delete"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id in ('product-images', 'avatars', 'gym-logos')
    and nullif(auth.jwt() ->> 'tenant_id', '') is not null
    and (storage.foldername(name))[1] = ('tenant_' || (auth.jwt() ->> 'tenant_id'))
  );

-- 5. Verification — ensure zero permissive anon write policies remain.
do $$
declare
  v_bad_count bigint;
begin
  select count(*) into v_bad_count
    from pg_policies
   where schemaname = 'storage'
     and tablename = 'objects'
     and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     and ('anon' = any(roles::text[]) or 'public' = any(roles::text[]));

  if v_bad_count > 0 then
    raise exception '0026 storage verification failed: % anon/public write policies still exist on storage.objects.', v_bad_count;
  end if;
end $$;

commit;

-- =============================================================================
-- 0025 — RLS & Direct PostgREST Lockdown (Phase 0C)
-- =============================================================================
-- Technical corrections applied vs. initial blueprint:
--   1. Drops ALL permissive policies (using (true) / with check (true)) on
--      members, gym_users, tenants, attendances, invoices, hardware_devices,
--      tenant_feature_flags (and related tenant tables) — not just members_read.
--   2. Does NOT rely on current_setting('app.tenant_id', true) on PostgREST
--      calls (which evaluates to NULL across connection poolers).
--   3. Revokes direct anon/authenticated PostgREST table privileges on all
--      sensitive tables and enables RLS with fail-closed default deny.
--      All tenant-scoped reads/writes run through server-verified Next.js API
--      routes (service_role) or credential-checked SECURITY DEFINER RPCs.
--   4. Revokes anon/authenticated EXECUTE on SECURITY DEFINER RPCs that accept
--      an unverified p_tenant_id or p_member_id so no RPC can be abused over
--      PostgREST with the public anon key.
-- =============================================================================

begin;

-- 1. Drop ALL existing policies on sensitive tables (including members_read,
--    members_insert_all, members_update_all, gym_users_read, tenants_read,
--    hardware_devices_enrollment_read, and any out-of-band permissive policies).
do $$
declare
  v_pol record;
begin
  for v_pol in
    select schemaname, tablename, policyname
      from pg_policies
     where schemaname = 'public'
       and tablename in (
         'members',
         'gym_users',
         'tenants',
         'attendances',
         'invoices',
         'hardware_devices',
         'tenant_feature_flags',
         'profiles',
         'branches',
         'leads',
         'trainers',
         'pt_subscriptions',
         'products',
         'orders',
         'gym_challenges',
         'platform_billing',
         'onboarding_requests',
         'fingerprint_enrollments',
         'fingerprint_templates'
       )
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      v_pol.policyname,
      v_pol.schemaname,
      v_pol.tablename
    );
  end loop;
end $$;

-- 2. Enable RLS and revoke direct anon/authenticated/public table access.
do $$
declare
  v_tbl text;
begin
  foreach v_tbl in array array[
    'members',
    'gym_users',
    'tenants',
    'attendances',
    'invoices',
    'hardware_devices',
    'tenant_feature_flags',
    'profiles',
    'branches',
    'leads',
    'trainers',
    'pt_subscriptions',
    'products',
    'orders',
    'gym_challenges',
    'platform_billing',
    'onboarding_requests',
    'fingerprint_enrollments',
    'fingerprint_templates'
  ] loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      execute format('alter table public.%I enable row level security', v_tbl);
      execute format('revoke all on table public.%I from public, anon, authenticated', v_tbl);
    end if;
  end loop;
end $$;

-- Ensure pilot_leads remains insert-only for anon (if present) and unreadable.
do $$
begin
  if to_regclass('public.pilot_leads') is not null then
    alter table public.pilot_leads enable row level security;
    revoke select, update, delete, truncate on table public.pilot_leads from public, anon, authenticated;
  end if;
end $$;

-- 3. Lock down SECURITY DEFINER RPCs that accept client-supplied tenant_id or
--    member_id without internal password verification.
--    Server-verified Next.js API routes invoke these via service_role.
do $$
declare
  v_fn record;
  v_locked_fns text[] := array[
    'fn_freeze_membership',
    'fn_unfreeze_membership',
    'fn_transfer_membership',
    'fn_tenant_set_upi_id',
    'fn_tenant_set_geofence',
    'fn_tenant_set_operating_hours',
    'fn_tenant_set_branding',
    'fn_lead_convert_to_member',
    'fn_pt_log_session',
    'fn_pt_create_subscription',
    'fn_store_checkout',
    'fn_store_complete_pickup',
    'fn_store_cancel_reservation',
    'fn_store_pending_reservations',
    'fn_product_adjust_stock',
    'fn_announcements_admin_list',
    'fn_announcements_upsert',
    'fn_announcements_delete',
    'fn_hardware_register',
    'fn_hardware_list',
    'fn_hardware_delete',
    'fn_hardware_authorize',
    'fn_hardware_punch',
    'fn_hardware_heartbeat',
    'fn_hardware_begin_enrollment',
    'fn_hardware_enrollment_state',
    'fn_hardware_capture_enrollment',
    'fn_hardware_clear_enrollment_capture',
    'fn_hardware_create_enrollment_job',
    'fn_hardware_claim_enrollment_job',
    'fn_hardware_report_enrollment',
    'fn_hardware_cancel_enrollment',
    'fn_hardware_unlink_fingerprint',
    'fn_hardware_enrollment_job_state',
    'fn_next_biometric_slot',
    'fn_hardware_auto_punch',
    'fn_device_tenant',
    'fn_gate_auto_punch',
    'fn_gate_checkout',
    'fn_member_link_hardware',
    'fn_member_self_checkin',
    'fn_member_set_password',
    'fn_staff_set_password',
    'fn_member_security_state',
    'fn_member_set_username',
    'fn_member_profile_update',
    'fn_member_set_avatar',
    'fn_platform_record_order',
    'fn_platform_activate_subscription',
    'fn_onboarding_record_order',
    'fn_onboard_provision',
    'fn_cashfree_dispatch',
    'fn_trainer_payout_report',
    'fn_staff_provision_owner'
  ];
begin
  for v_fn in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = any(v_locked_fns)
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn.sig);
    execute format('grant execute on function %s to service_role', v_fn.sig);
  end loop;
end $$;

-- Drop any lingering no-arg unauthenticated superadmin directory reader.
drop function if exists public.fn_superadmin_list_tenants();

-- 4. Verification assertions — fail loudly if any gap remains.
do $$
declare
  v_bad text[] := array[]::text[];
  v_tbl text;
  v_pol_count bigint;
begin
  foreach v_tbl in array array[
    'members',
    'gym_users',
    'tenants',
    'attendances',
    'invoices',
    'hardware_devices',
    'tenant_feature_flags'
  ] loop
    if to_regclass(format('public.%I', v_tbl)) is not null then
      select count(*) into v_pol_count
        from pg_policies
       where schemaname = 'public'
         and tablename = v_tbl;
      if v_pol_count > 0 then
        v_bad := array_append(v_bad, format('%s still has %s RLS policies', v_tbl, v_pol_count));
      end if;

      if has_table_privilege('anon', format('public.%I', v_tbl), 'SELECT')
         or has_table_privilege('anon', format('public.%I', v_tbl), 'INSERT')
         or has_table_privilege('anon', format('public.%I', v_tbl), 'UPDATE')
         or has_table_privilege('anon', format('public.%I', v_tbl), 'DELETE') then
        v_bad := array_append(v_bad, format('anon still holds table privileges on public.%s', v_tbl));
      end if;

      if has_table_privilege('authenticated', format('public.%I', v_tbl), 'SELECT')
         or has_table_privilege('authenticated', format('public.%I', v_tbl), 'INSERT')
         or has_table_privilege('authenticated', format('public.%I', v_tbl), 'UPDATE')
         or has_table_privilege('authenticated', format('public.%I', v_tbl), 'DELETE') then
        v_bad := array_append(v_bad, format('authenticated still holds table privileges on public.%s', v_tbl));
      end if;
    end if;
  end loop;

  if cardinality(v_bad) > 0 then
    raise exception '0025 RLS lockdown verification failed: %', array_to_string(v_bad, '; ');
  end if;
end $$;

commit;

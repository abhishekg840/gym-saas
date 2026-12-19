-- Phase 30: Vyroniq Pro Member (₹49/month) — AI Workout, Progress Logs, Indian Diet & Macro Tracker
-- Strictly scoped by tenant_id and member_id; RLS enabled with zero anon/authenticated direct PostgREST access.

create table if not exists public.member_pro_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  plan_code text not null default 'pro_49',
  amount_inr numeric(10,2) not null default 49.00,
  status text not null check (status in ('pending','active','expired','cancelled')),
  starts_at timestamptz,
  expires_at timestamptz,
  payment_provider text check (payment_provider in ('cashfree','upi','manual')),
  provider_order_id text unique,
  created_at timestamptz not null default now()
);

create index if not exists idx_member_pro_subs_lookup
  on public.member_pro_subscriptions (tenant_id, member_id, status, expires_at desc);

create table if not exists public.member_fitness_profiles (
  member_id uuid primary key references public.members(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  weight_kg numeric(5,2),
  height_cm numeric(5,2),
  goal text check (goal in ('bodybuilding','muscle_gain','powerlifting','strength','fat_loss')),
  experience text check (experience in ('beginner','intermediate','advanced')),
  days_per_week integer check (days_per_week is null or (days_per_week >= 1 and days_per_week <= 7)),
  diet_type text check (diet_type in ('veg','eggetarian','non_veg')),
  updated_at timestamptz not null default now()
);

create index if not exists idx_member_fitness_profiles_tenant
  on public.member_fitness_profiles (tenant_id, member_id);

create table if not exists public.member_workout_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  goal text,
  split_name text,
  plan_json jsonb not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_member_workout_plans_active
  on public.member_workout_plans (tenant_id, member_id, is_active, created_at desc);

create table if not exists public.member_workout_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  plan_id uuid references public.member_workout_plans(id) on delete set null,
  exercise_name text not null,
  set_number integer not null check (set_number > 0),
  reps integer not null check (reps > 0),
  weight_kg numeric(6,2) not null check (weight_kg >= 0),
  rest_seconds integer check (rest_seconds is null or rest_seconds >= 0),
  logged_at timestamptz not null default now()
);

create index if not exists idx_member_workout_logs_member
  on public.member_workout_logs (tenant_id, member_id, exercise_name, logged_at desc);

create table if not exists public.member_diet_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  diet_type text not null check (diet_type in ('veg','eggetarian','non_veg')),
  target_calories integer,
  target_protein_g integer,
  target_carbs_g integer,
  target_fats_g integer,
  meals_json jsonb not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_member_diet_plans_active
  on public.member_diet_plans (tenant_id, member_id, is_active, created_at desc);

create table if not exists public.member_nutrition_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  log_date date not null default current_date,
  meal_slot text check (meal_slot in ('breakfast','lunch','snack','dinner')),
  food_name text not null,
  quantity_label text,
  calories numeric(7,2) not null check (calories >= 0),
  protein_g numeric(6,2) not null check (protein_g >= 0),
  carbs_g numeric(6,2) not null default 0 check (carbs_g >= 0),
  fats_g numeric(6,2) not null default 0 check (fats_g >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_member_nutrition_logs_daily
  on public.member_nutrition_logs (tenant_id, member_id, log_date desc, created_at desc);

-- Phase 0 Security Invariant: Enable RLS and revoke direct anon/authenticated PostgREST access.
-- All reads and writes go through server-verified Next.js API routes using supabaseAdmin.
alter table public.member_pro_subscriptions enable row level security;
alter table public.member_fitness_profiles enable row level security;
alter table public.member_workout_plans enable row level security;
alter table public.member_workout_logs enable row level security;
alter table public.member_diet_plans enable row level security;
alter table public.member_nutrition_logs enable row level security;

revoke all on table public.member_pro_subscriptions from anon, authenticated;
revoke all on table public.member_fitness_profiles from anon, authenticated;
revoke all on table public.member_workout_plans from anon, authenticated;
revoke all on table public.member_workout_logs from anon, authenticated;
revoke all on table public.member_diet_plans from anon, authenticated;
revoke all on table public.member_nutrition_logs from anon, authenticated;

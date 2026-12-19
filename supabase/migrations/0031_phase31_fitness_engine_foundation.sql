-- Phase 31: Connected Fitness Engine Foundation
-- Extends 0030 tables, adds exercise_catalog, food_catalog, member_weight_logs, member_water_logs.
-- Preserves Phase 0 security invariants: RLS enabled + zero anon/authenticated direct PostgREST access.

-- 1. Extend public.member_fitness_profiles
alter table public.member_fitness_profiles
  add column if not exists age integer check (age is null or (age >= 13 and age <= 100)),
  add column if not exists gender text check (gender is null or gender in ('male','female','other')),
  add column if not exists goal_weight_kg numeric(5,2),
  add column if not exists activity_level text check (activity_level is null or activity_level in ('sedentary','light','moderate','active','very_active')),
  add column if not exists session_duration_min integer check (session_duration_min is null or (session_duration_min >= 15 and session_duration_min <= 180)),
  add column if not exists preferred_split text,
  add column if not exists equipment text[] not null default '{}',
  add column if not exists injuries text[] not null default '{}',
  add column if not exists allergies text[] not null default '{}',
  add column if not exists budget_tier text not null default 'mid' check (budget_tier in ('low','mid','high')),
  add column if not exists meals_per_day integer not null default 4 check (meals_per_day >= 2 and meals_per_day <= 7),
  add column if not exists bmr integer,
  add column if not exists tdee integer,
  add column if not exists target_calories integer,
  add column if not exists target_protein_g integer,
  add column if not exists target_carbs_g integer,
  add column if not exists target_fats_g integer,
  add column if not exists water_target_ml integer not null default 3000;

-- 2. Create public.exercise_catalog
create table if not exists public.exercise_catalog (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  movement_pattern text,
  primary_muscle text not null,
  secondary_muscles text[] not null default '{}',
  equipment text[] not null default '{}',
  contraindications text[] not null default '{}',
  default_increment_kg numeric(4,2) not null default 2.5,
  instructions text,
  demo_url text,
  alternatives text[] not null default '{}'
);

insert into public.exercise_catalog
  (slug, name, movement_pattern, primary_muscle, secondary_muscles, equipment, contraindications, default_increment_kg, instructions, alternatives)
values
  ('barbell-bench-press', 'Barbell Bench Press', 'horizontal_push', 'chest', array['triceps','front_delts'], array['barbell','bench'], array['shoulder_impingement'], 2.5, 'Retract shoulder blades, lower bar to mid-chest under control, press explosively.', array['incline-db-press','cable-fly']),
  ('incline-db-press', 'Incline DB Press', 'incline_push', 'upper_chest', array['front_delts','triceps'], array['dumbbells','bench'], array['shoulder_impingement'], 2.0, 'Set bench to 30 degrees, press dumbbells smoothly without locking elbows harshly.', array['barbell-bench-press','cable-fly']),
  ('overhead-press', 'Overhead Press', 'vertical_push', 'shoulders', array['triceps','upper_chest'], array['barbell','dumbbells'], array['shoulder_impingement','lower_back'], 2.5, 'Brace core and glutes, press bar overhead in a straight vertical path.', array['lateral-raise']),
  ('lat-pulldown', 'Lat Pulldown', 'vertical_pull', 'lats', array['biceps','rear_delts'], array['cable'], array[]::text[], 2.5, 'Pull bar to upper chest by driving elbows down and back.', array['pull-up']),
  ('barbell-row', 'Barbell Row', 'horizontal_pull', 'mid_back', array['lats','biceps','rear_delts'], array['barbell'], array['lower_back'], 2.5, 'Hinge at hips with flat back, row bar toward lower ribs.', array['lat-pulldown']),
  ('pull-up', 'Pull-Up', 'vertical_pull', 'lats', array['biceps','core'], array['pullup_bar'], array[]::text[], 2.5, 'Start from dead hang, pull chest toward bar with controlled descent.', array['lat-pulldown']),
  ('barbell-squat', 'Barbell Back Squat', 'squat', 'quads', array['glutes','core'], array['barbell','rack'], array['knee_pain','lower_back'], 2.5, 'Brace core, sit hips back and down to parallel, drive through mid-foot.', array['leg-press']),
  ('leg-press', 'Leg Press', 'squat', 'quads', array['glutes'], array['machine'], array['knee_pain'], 5.0, 'Place feet shoulder-width, lower sled until knees reach 90 degrees without rounding lower back.', array['barbell-squat']),
  ('romanian-deadlift', 'Romanian Deadlift', 'hinge', 'hamstrings', array['glutes','lower_back'], array['barbell','dumbbells'], array['lower_back'], 2.5, 'Push hips back with soft knees keeping bar close to thighs until hamstring stretch.', array['leg-curl']),
  ('barbell-deadlift', 'Barbell Deadlift', 'hinge', 'posterior_chain', array['glutes','hamstrings','upper_back'], array['barbell'], array['lower_back'], 5.0, 'Take slack out of bar, brace hard, push floor away while keeping spine neutral.', array['romanian-deadlift']),
  ('leg-curl', 'Seated / Lying Leg Curl', 'knee_flexion', 'hamstrings', array[]::text[], array['machine'], array[]::text[], 2.5, 'Curl pad smoothly and control the eccentric for 2 seconds.', array['romanian-deadlift']),
  ('lateral-raise', 'Dumbbell Lateral Raise', 'isolation_shoulder', 'side_delts', array['traps'], array['dumbbells','cable'], array['shoulder_impingement'], 1.0, 'Raise arms slightly in front of torso to shoulder height with soft elbows.', array['overhead-press']),
  ('tricep-pushdown', 'Tricep Rope Pushdown', 'elbow_extension', 'triceps', array[]::text[], array['cable'], array['elbow_tendinitis'], 2.5, 'Pin elbows at sides, extend forearms down and spread rope at bottom.', array[]::text[]),
  ('bicep-curl', 'Dumbbell Bicep Curl', 'elbow_flexion', 'biceps', array['forearms'], array['dumbbells','barbell'], array['elbow_tendinitis'], 1.0, 'Keep elbows steady, curl with full supination without swinging torso.', array[]::text[]),
  ('cable-fly', 'Cable Chest Fly', 'horizontal_adduction', 'chest', array['front_delts'], array['cable'], array[]::text[], 2.5, 'Sweep arms in a wide arc and squeeze chest at midline for 1 second.', array['incline-db-press']),
  ('calf-raise', 'Standing Calf Raise', 'ankle_plantarflexion', 'calves', array[]::text[], array['machine','dumbbells'], array[]::text[], 2.5, 'Pause 1 second at full bottom stretch and 1 second at peak contraction.', array[]::text[]),
  ('plank', 'Plank Hold', 'anti_extension', 'core', array['shoulders','glutes'], array['bodyweight'], array[]::text[], 0.0, 'Maintain straight line from head to heels, brace abs and glutes.', array[]::text[])
on conflict (slug) do nothing;

-- 3. Create public.food_catalog
create table if not exists public.food_catalog (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  created_by_member_id uuid references public.members(id) on delete set null,
  name text not null,
  diet_type text not null check (diet_type in ('veg','eggetarian','non_veg')),
  serving_label text not null,
  serving_grams numeric(6,2),
  calories numeric(7,2) not null check (calories >= 0),
  protein_g numeric(6,2) not null check (protein_g >= 0),
  carbs_g numeric(6,2) not null check (carbs_g >= 0),
  fats_g numeric(6,2) not null check (fats_g >= 0),
  budget_tier text not null default 'mid' check (budget_tier in ('low','mid','high')),
  meal_tags text[] not null default '{}',
  swap_group text
);

create unique index if not exists idx_food_catalog_global_name
  on public.food_catalog (lower(name), lower(serving_label))
  where tenant_id is null;

insert into public.food_catalog
  (name, diet_type, serving_label, serving_grams, calories, protein_g, carbs_g, fats_g, budget_tier, meal_tags, swap_group)
values
  ('Toned Milk', 'veg', '250ml glass', 250, 150, 8.0, 12.0, 7.5, 'low', array['breakfast','snack'], 'dairy'),
  ('Paneer', 'veg', '100g', 100, 265, 18.0, 2.5, 20.0, 'mid', array['lunch','dinner'], 'protein_veg'),
  ('Soya Chunks (dry)', 'veg', '50g', 50, 173, 26.0, 16.5, 0.3, 'low', array['lunch','dinner','snack'], 'protein_veg'),
  ('Moong / Toor Dal', 'veg', '1 katori (150g)', 150, 145, 8.5, 22.0, 2.2, 'low', array['lunch','dinner'], 'legume'),
  ('Rajma (cooked)', 'veg', '1 katori (150g)', 150, 190, 11.0, 32.0, 1.5, 'low', array['lunch','dinner'], 'legume'),
  ('Kabuli Chana (cooked)', 'veg', '1 katori (150g)', 150, 210, 11.5, 34.0, 3.2, 'low', array['lunch','snack'], 'legume'),
  ('Dahi (Curd)', 'veg', '200g bowl', 200, 120, 6.2, 9.4, 6.0, 'low', array['breakfast','lunch','snack'], 'dairy'),
  ('Whole Wheat Roti', 'veg', '1 roti (35g)', 35, 105, 3.2, 20.0, 1.0, 'low', array['lunch','dinner'], 'carb_staple'),
  ('Cooked Rice', 'veg', '1 katori (150g)', 150, 195, 4.0, 42.0, 0.4, 'low', array['lunch','dinner'], 'carb_staple'),
  ('Rolled Oats', 'veg', '50g', 50, 190, 6.5, 33.0, 3.5, 'low', array['breakfast'], 'carb_staple'),
  ('Peanut Butter', 'veg', '1 tbsp (16g)', 16, 95, 4.0, 3.2, 8.0, 'mid', array['breakfast','snack'], 'healthy_fat'),
  ('Whey Protein', 'veg', '1 scoop (30g)', 30, 120, 24.0, 3.0, 1.5, 'high', array['snack','breakfast'], 'protein_powder'),
  ('Banana', 'veg', '1 medium', 110, 105, 1.3, 27.0, 0.4, 'low', array['breakfast','snack'], 'fruit'),
  ('Boiled Whole Egg', 'eggetarian', '1 egg', 50, 72, 6.3, 0.4, 5.0, 'low', array['breakfast','snack','dinner'], 'protein_egg'),
  ('Boiled Egg White', 'eggetarian', '1 egg white', 33, 17, 3.6, 0.2, 0.1, 'low', array['breakfast','snack','dinner'], 'protein_egg'),
  ('Chicken Breast (cooked)', 'non_veg', '100g', 100, 165, 31.0, 0.0, 3.6, 'mid', array['lunch','dinner'], 'protein_non_veg'),
  ('Rohu / Grilled Fish', 'non_veg', '100g', 100, 140, 22.0, 0.0, 5.0, 'mid', array['lunch','dinner'], 'protein_non_veg')
on conflict do nothing;

-- 4. Create public.member_weight_logs & public.member_water_logs
create table if not exists public.member_weight_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  log_date date not null default current_date,
  weight_kg numeric(5,2) not null check (weight_kg > 20 and weight_kg < 350),
  ema_7d numeric(5,2),
  created_at timestamptz not null default now(),
  unique (member_id, log_date)
);

create index if not exists idx_member_weight_logs_lookup
  on public.member_weight_logs (tenant_id, member_id, log_date desc);

create table if not exists public.member_water_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.members(id) on delete cascade,
  log_date date not null default current_date,
  amount_ml integer not null check (amount_ml > 0 and amount_ml <= 5000),
  created_at timestamptz not null default now()
);

create index if not exists idx_member_water_logs_lookup
  on public.member_water_logs (tenant_id, member_id, log_date desc);

-- Phase 0 Security Invariant: Enable RLS and revoke direct anon/authenticated PostgREST access.
alter table public.exercise_catalog enable row level security;
alter table public.food_catalog enable row level security;
alter table public.member_weight_logs enable row level security;
alter table public.member_water_logs enable row level security;

revoke all on table public.exercise_catalog from anon, authenticated;
revoke all on table public.food_catalog from anon, authenticated;
revoke all on table public.member_weight_logs from anon, authenticated;
revoke all on table public.member_water_logs from anon, authenticated;

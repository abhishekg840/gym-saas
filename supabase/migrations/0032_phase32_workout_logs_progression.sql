-- Phase 32: Workout Logs Progression Metadata (Warmup, RPE/RIR, Epley e1RM, PR flag)
alter table public.member_workout_logs
  add column if not exists is_warmup boolean not null default false,
  add column if not exists rpe numeric(3,1),
  add column if not exists rir integer,
  add column if not exists e1rm numeric(6,2),
  add column if not exists is_pr boolean not null default false;

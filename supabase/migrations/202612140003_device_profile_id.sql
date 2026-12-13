alter table public.devices
  add column if not exists profile_id text;

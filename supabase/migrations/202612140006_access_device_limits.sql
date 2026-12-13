alter table public.access_codes
  add column if not exists max_devices int not null default 1;

alter table public.devices
  add column if not exists session_started_at timestamptz;

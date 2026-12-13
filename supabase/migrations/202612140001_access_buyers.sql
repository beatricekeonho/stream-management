alter table public.access_codes
  add column if not exists buyer_username text,
  add column if not exists plan text,
  add column if not exists duration text,
  add column if not exists location text,
  add column if not exists device text;

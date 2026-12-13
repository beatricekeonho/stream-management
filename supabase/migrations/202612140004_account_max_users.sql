alter table public.accounts
  add column if not exists max_users int not null default 1;

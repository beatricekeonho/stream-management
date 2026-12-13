alter table public.accounts
  add column if not exists account_type text;

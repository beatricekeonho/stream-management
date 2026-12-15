-- Kunci sesi per akun: mencegah dua proses me-refresh token (Disney merotasi refresh token)
-- secara bersamaan, yang membuat Disney mencabut seluruh family token.
create table public.session_locks (
  key text primary key,
  owner text not null,
  locked_until timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.session_locks enable row level security;
grant select, insert, update, delete on public.session_locks to service_role;

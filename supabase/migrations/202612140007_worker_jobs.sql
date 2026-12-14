create table public.worker_jobs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  action text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  result text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.worker_jobs enable row level security;

create policy "owners manage worker jobs" on public.worker_jobs
  for all using (exists (select 1 from public.accounts a where a.id = account_id and a.owner_id = auth.uid()));

grant select, insert, update, delete on public.worker_jobs to authenticated, service_role;

create index worker_jobs_pending_idx on public.worker_jobs (status, created_at);

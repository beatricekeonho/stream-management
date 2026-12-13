grant usage on schema public to anon, authenticated, service_role;
grant select,insert,update,delete on public.accounts to authenticated, service_role;
grant select,insert,update,delete on public.devices to authenticated, service_role;
grant select,insert,update,delete on public.profiles to authenticated, service_role;
grant select,insert,update,delete on public.access_codes to authenticated, service_role;
grant select,insert,update,delete on public.audit_logs to authenticated, service_role;

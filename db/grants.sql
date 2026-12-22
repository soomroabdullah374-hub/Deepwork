-- DeepWork — who may call what. Run last, after functions.sql and api.sql; safe to re-run.
--
-- Supabase lets `anon` (anyone holding the public key) run every new function by default.
-- Here nobody runs anything without signing in, and the worker_* functions, which act for
-- every user, are only for the server itself.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname as name
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
       and not exists (select 1 from pg_depend d
                        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.name like 'worker\_%' or f.name like 'dw\_%' then
      execute format('grant execute on function %s to service_role', f.sig);
    else
      execute format('grant execute on function %s to authenticated, service_role', f.sig);
    end if;
  end loop;
end $$;

-- What comes later starts closed as well.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

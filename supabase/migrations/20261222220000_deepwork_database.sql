-- DeepWork's data and sign-in live in this project now (they were in Neon until December 2026).
--
-- The database is defined once, in db/*.sql, and tested locally with scripts/test-db-local.sh.
-- To put it on a Supabase project, run those files in this order (the SQL editor, or psql with
-- the project's connection string):
--
--   db/schema.sql  db/functions.sql  db/api.sql  db/grants.sql  db/cron.sql
--
-- cron.sql goes by itself, a minute later: in one transaction with the others pg_cron misses it.
--
-- They were applied to the live project by fetching them from this repository at a pinned
-- commit, like this:
--
--   do $$
--   declare f text; r extensions.http_response;
--   begin
--     foreach f in array array['schema', 'functions', 'api', 'grants'] loop  -- and then 'cron', alone
--       r := extensions.http_get('https://raw.githubusercontent.com/<owner>/<repo>/<commit>/db/' || f || '.sql');
--       if r.status <> 200 then raise exception 'could not fetch %: %', f, r.status; end if;
--       execute r.content;
--     end loop;
--   end $$;
--
-- The Neon dispatcher login is no longer handed out.
create or replace function public.dw_secrets() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb)
    from vault.decrypted_secrets
   where name in ('llm_api_key', 'assemblyai_api_key', 'elevenlabs_api_key', 'fcm_service_account')
$$;
revoke all on function public.dw_secrets() from public, anon, authenticated;
grant execute on function public.dw_secrets() to service_role;

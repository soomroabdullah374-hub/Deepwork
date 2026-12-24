-- DeepWork — the server's own clock (Supabase only: it needs pg_cron and pg_net). Safe to re-run.
--
-- Run it after grants.sql, BY ITSELF and a minute later. pg_cron hears of changed jobs through
-- Postgres' queue of changes, which holds about 4,000 of them. All of db/*.sql in one transaction
-- is more, and then it goes on with the jobs it had, without a word (that happened here from 22 to
-- 24 December 2026). Whether the clock runs these jobs: supabase/tests/e2e.sql, "the clock".
--
-- The phone rings from alarms of its own. Every minute one small look-up inside the database
-- asks whether any phone's alarm is due, and only then is the dispatcher Edge Function
-- called to nudge that phone. Nothing else runs more than once an hour.
create or replace function worker_tick() returns boolean
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not worker_alarms_due() then
    return false;
  end if;
  perform net.http_post(
    url := 'https://kqlrbkgiedrkhzthbqxk.supabase.co/functions/v1/dispatcher',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', dw_cron_secret()),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
  return true;
end $$;
revoke all on function worker_tick() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname like 'deepwork-%';
select cron.schedule('deepwork-alarms', '* * * * *', 'select public.worker_tick()');
select cron.schedule('deepwork-missed', '7 * * * *', 'select public.worker_mark_missed()');
select cron.schedule('deepwork-horizon', '23 19 * * *', 'select public.worker_extend_horizon()');
-- pg_cron writes a line for every run: a week of them is enough
select cron.schedule('deepwork-cron-log', '41 19 * * *',
                     $job$delete from cron.job_run_details where end_time < now() - interval '7 days'$job$);

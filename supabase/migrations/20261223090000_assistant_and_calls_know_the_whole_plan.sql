-- Calls and the assistant work on the whole plan: any item, reminders of your own, the daily
-- call, reminder times, a weekly class at new days or a new time. A weekly series that was used
-- keeps its past when it ends (deleted_at), so your insights stay true.
--
-- The functions live in db/functions.sql and db/api.sql; on the live project they were loaded
-- from this repository at a pinned commit, followed by db/grants.sql (see
-- 20261222220000_deepwork_database.sql for how).
alter table public.commitments add column if not exists deleted_at timestamptz;

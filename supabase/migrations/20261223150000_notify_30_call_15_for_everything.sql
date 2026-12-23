-- Everything on the schedule and every reminder notifies 30 minutes before and calls 15 minutes
-- before, every time. db/schema.sql already has this for a new database.

alter table public.profiles alter column default_call_min set default 15;
alter table public.profiles alter column call_mode set default 'always';

-- who still has the old standard times gets the new ones; times set by hand stay
update public.profiles set default_call_min = 15 where default_call_min = 10;
update public.profiles set call_mode = 'always' where call_mode = 'missed';

-- minutes before at_time (null: the usual ones); 0: no notification before it, the call right at it
alter table public.reminders add column if not exists lead_min int check (lead_min between 0 and 240);
alter table public.reminders add column if not exists call_lead_min int check (call_lead_min between 0 and 240);

-- until now a reminder rang at its time: the ones asked for as a call at a time keep doing so
update public.reminders set lead_min = 0, call_lead_min = 0 where mode = 'call' and about = 'note' and created_by = 'assistant';

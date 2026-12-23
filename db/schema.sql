-- DeepWork — tables, on Supabase Postgres, with Row Level Security.
--
-- Sign-in is Supabase Auth. The api Edge Function checks the user's JWT and passes it on to
-- PostgREST, which puts its claims in request.jwt.claims and runs the query as
-- `authenticated`. current_uid() reads the user from there, so every policy below resolves
-- to the signed-in user. Nothing is granted to `anon`: without a signed-in user the
-- database answers nothing.

-- ───────────────────────── extensions and roles
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- Supabase has these roles already; local test databases get them here.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;
grant usage on schema public to authenticated, service_role;

-- ───────────────────────── helpers
create or replace function current_uid() returns text
language sql stable set search_path = '' as $$
  select nullif(coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'sub', '')
$$;

create or replace function touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ───────────────────────── profiles
create table profiles (
  user_id               text primary key default current_uid(),
  display_name          text not null default '' check (char_length(display_name) <= 80),
  timezone              text not null default 'Asia/Karachi',
  language              text not null default 'en' check (language in ('en', 'ur-Latn')),
  -- Notifications and calls for everything on the calendar and every reminder, unless it has its own times.
  default_lead_min      int  not null default 30 check (default_lead_min between 0 and 240),   -- 0: no notification
  default_call_min      int  not null default 15 check (default_call_min between 0 and 240),   -- 0: no call
  call_for              text not null default 'all' check (call_for in ('all', 'focus', 'off')),
  -- always: ring every time; missed: ring only when the notification was not answered
  call_mode             text not null default 'always' check (call_mode in ('missed', 'always')),
  daily_call_at         time default '08:00',            -- the call that tells the day (null: off)
  briefing_at           time default '07:30',            -- the morning note (null: off)
  evening_at            time default '21:30',            -- the evening review note (null: off)
  -- Quiet hours hold back notes (briefing, deadlines, missed), never planned reminders or calls.
  quiet_start           time not null default '23:00',
  quiet_end             time not null default '07:00',
  weekly_target_min     int check (weekly_target_min between 30 and 6000),
  theme                 text not null default 'auto' check (theme in ('light', 'dark', 'auto')),
  notifications_enabled boolean not null default true,
  hide_titles           boolean not null default false,  -- generic text on the lock screen
  speak_replies         boolean not null default true,
  assistant_auto_apply  boolean not null default false,
  onboarded_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create trigger profiles_touch before update on profiles
  for each row execute function touch_updated_at();

-- ───────────────────────── goals and plan
create table goals (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null default current_uid(),
  title      text not null check (char_length(title) between 3 and 80),
  why        text check (char_length(why) <= 500),
  start_date date,                 -- sessions begin on this day (null: right away)
  deadline   date not null,
  status     text not null default 'active' check (status in ('active', 'paused', 'done')),
  created_by text not null default 'app' check (created_by in ('app', 'assistant')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint goals_start_before_deadline check (start_date is null or start_date <= deadline)
);
create index goals_user_status on goals (user_id, status);
create trigger goals_touch before update on goals
  for each row execute function touch_updated_at();

create table milestones (
  id       uuid primary key default gen_random_uuid(),
  user_id  text not null default current_uid(),
  goal_id  uuid not null,
  position int  not null check (position >= 0),
  title    text not null check (char_length(title) between 1 and 120),
  done_at  timestamptz,
  foreign key (goal_id, user_id) references goals (id, user_id) on delete cascade,
  constraint milestones_goal_position unique (goal_id, position) deferrable initially deferred
);
create index milestones_user on milestones (user_id);

create table schedule_rules (
  goal_id       uuid primary key,
  user_id       text not null default current_uid(),
  weekdays      smallint[] not null check (cardinality(weekdays) between 1 and 7
                                           and weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),  -- 0=Sun..6=Sat
  start_time    time not null,
  duration_min  int  not null check (duration_min between 10 and 480),
  lead_min      int check (lead_min between 0 and 240),       -- null: the profile's default
  call_lead_min int check (call_lead_min between 0 and 240),  -- null: the profile's default
  foreign key (goal_id, user_id) references goals (id, user_id) on delete cascade
);
create index schedule_rules_user on schedule_rules (user_id);

-- ───────────────────────── commitments: anything with a time that isn't a goal's session
-- (class, gym, work), weekly or once. `focus` ones are deep-work sessions without a goal:
-- they can be started, finished and missed like a goal's sessions.
create table commitments (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null default current_uid(),
  title         text not null check (char_length(title) between 1 and 80),
  note          text check (char_length(note) <= 280),
  focus         boolean not null default false,
  weekdays      smallint[] not null default '{}' check (weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  start_time    time not null,
  duration_min  int  not null check (duration_min between 5 and 1440),
  one_off_date  date,                 -- set for a single occurrence instead of weekly
  starts_on     date,                 -- weekly series begin on this date (inclusive)
  lead_min      int check (lead_min between 0 and 240),       -- null: the profile's default
  call_lead_min int check (call_lead_min between 0 and 240),  -- null: the profile's default
  created_by    text not null default 'app' check (created_by in ('app', 'assistant')),
  deleted_at    timestamptz,          -- a weekly series that ended but was used: kept for its past
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, user_id),
  check (one_off_date is not null or cardinality(weekdays) between 1 and 7)
);
create index commitments_user on commitments (user_id);
create trigger commitments_touch before update on commitments
  for each row execute function touch_updated_at();

-- ───────────────────────── reminders: "call me at 5 about the doctor", "every morning at 7
-- call me and tell me my schedule". They take no time on the calendar, so they never clash.
create table reminders (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null default current_uid(),
  title      text not null check (char_length(title) between 1 and 120),
  about      text not null default 'note' check (about in ('note', 'schedule')),  -- schedule: tells the day
  mode       text not null default 'call' check (mode in ('call', 'notify')),
  at_time    time not null,
  on_date    date,                    -- set for once instead of weekly
  weekdays   smallint[] not null default '{}' check (weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  -- minutes before at_time (null: the usual ones); 0: no notification before it, the call right at it
  lead_min      int check (lead_min between 0 and 240),
  call_lead_min int check (call_lead_min between 0 and 240),
  enabled    boolean not null default true,
  created_by text not null default 'app' check (created_by in ('app', 'assistant')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (on_date is not null or cardinality(weekdays) between 1 and 7)
);
create index reminders_user on reminders (user_id);
create trigger reminders_touch before update on reminders
  for each row execute function touch_updated_at();

-- ───────────────────────── THE no-overlap table
-- Every concrete block on the calendar: sessions AND expanded commitment occurrences.
create table calendar_blocks (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null default current_uid(),
  kind          text not null check (kind in ('session', 'commitment')),
  goal_id       uuid,
  commitment_id uuid,
  title         text not null,
  period        tstzrange not null check (not isempty(period) and lower_inc(period) and not upper_inc(period)
                                          and not lower_inf(period) and not upper_inf(period)),
  slot_start    timestamptz,         -- the rule/commitment slot this block was generated for; kept when moved
  status        text not null default 'planned'
                check (status in ('planned', 'in_progress', 'done', 'skipped', 'missed', 'snoozed', 'cancelled')),
  planned_min   int,                 -- its length as planned, once it was started, cut short or extended
  minutes_done  int check (minutes_done between 0 and 1440),
  rating        smallint check (rating between 1 and 5),       -- how the session went, 5 is best
  note          text check (char_length(note) <= 280),
  lead_min      int check (lead_min between 0 and 240),       -- this one only; null: its series' times
  call_lead_min int check (call_lead_min between 0 and 240),
  started_at    timestamptz,
  finished_at   timestamptz,
  action_key    text,                -- the last change the phone sent, so sending it twice counts once
  created_by    text not null default 'app' check (created_by in ('app', 'generator', 'assistant')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (goal_id, user_id) references goals (id, user_id) on delete cascade,
  foreign key (commitment_id, user_id) references commitments (id, user_id) on delete cascade,
  -- a session belongs to a goal or to a focus commitment; anything else is a commitment's
  check ((goal_id is null) <> (commitment_id is null)),
  check (kind = 'session' or commitment_id is not null),
  -- Nothing may appear twice at one time: no two live blocks of one user may overlap.
  -- '[)' ranges let 18:00–19:00 and 19:00–20:00 sit back to back.
  constraint no_overlap exclude using gist (user_id with =, period with &&)
    where (status not in ('cancelled', 'skipped'))
);
create index calendar_blocks_user_start on calendar_blocks (user_id, lower(period));
create index calendar_blocks_open on calendar_blocks (upper(period))
  where kind = 'session' and status in ('planned', 'snoozed', 'in_progress');
create unique index calendar_blocks_goal_slot on calendar_blocks (goal_id, slot_start)
  where goal_id is not null and slot_start is not null;
create unique index calendar_blocks_commitment_slot on calendar_blocks (commitment_id, slot_start)
  where commitment_id is not null and slot_start is not null;
create trigger calendar_blocks_touch before update on calendar_blocks
  for each row execute function touch_updated_at();

-- Keep the denormalised block titles (and kinds) in step with their goal or commitment.
create or replace function sync_block_titles() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'goals' then
    if new.title is distinct from old.title then
      update calendar_blocks set title = new.title where goal_id = new.id;
    end if;
  elsif new.title is distinct from old.title or new.focus is distinct from old.focus then
    update calendar_blocks
       set title = new.title, kind = case when new.focus then 'session' else 'commitment' end
     where commitment_id = new.id;
  end if;
  return new;
end $$;
create trigger goals_sync_titles after update of title on goals
  for each row execute function sync_block_titles();
create trigger commitments_sync_titles after update of title, focus on commitments
  for each row execute function sync_block_titles();

-- ───────────────────────── phones
create table devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null default current_uid(),
  fcm_token   text not null unique check (char_length(fcm_token) between 20 and 4096),
  platform    text not null check (platform in ('ios', 'android')),
  updated_at  timestamptz not null default now()
);
create index devices_user on devices (user_id);

-- The alarms a phone has set for itself: it rings and notifies on its own, without the
-- server. This copy (ids and times only) lets the server nudge the phone through Firebase
-- when an alarm is due, in case the phone's battery saver dropped it; the phone ignores the
-- nudge when that alarm already went off.
create table phone_alarms (
  user_id  text not null default current_uid(),
  alarm_id text not null check (char_length(alarm_id) between 1 and 120),
  kind     text not null check (kind in ('notify', 'call')),
  at       timestamptz not null,
  sent_at  timestamptz,
  primary key (user_id, alarm_id)
);
create index phone_alarms_due on phone_alarms (at) where sent_at is null;

-- What the phone last said about itself: which permissions are on, and what its alarms did
-- ("due 17:50, rang 17:50, answered"). This is how a call that didn't ring gets explained.
create table phone_status (
  user_id     text primary key default current_uid(),
  app_version text check (char_length(app_version) <= 40),
  model       text check (char_length(model) <= 80),
  os_version  text check (char_length(os_version) <= 40),
  checks      jsonb not null default '{}',
  log         jsonb not null default '[]',
  updated_at  timestamptz not null default now()
);

-- ───────────────────────── assistant audit + undo
create table assistant_runs (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null default current_uid(),
  transcript    text not null check (char_length(transcript) <= 2000),
  language      text,
  plan          jsonb not null,
  checks        jsonb not null,
  applied_at    timestamptz,
  undo_until    timestamptz,
  undo_payload  jsonb,
  undone_at     timestamptz,
  created_at    timestamptz not null default now()
);
create index assistant_runs_user_created on assistant_runs (user_id, created_at desc);

-- ───────────────────────── RLS: every table, enabled and forced
do $$
declare t text;
begin
  foreach t in array array['profiles', 'goals', 'milestones', 'schedule_rules', 'commitments', 'reminders',
                           'calendar_blocks', 'devices', 'phone_alarms', 'phone_status', 'assistant_runs']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format($p$create policy own_rows on %I for all to authenticated
                      using (user_id = (select current_uid()))
                      with check (user_id = (select current_uid()))$p$, t);
    -- Supabase grants new tables to anon and authenticated; keep only what is needed
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
  end loop;
end $$;

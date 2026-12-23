-- DeepWork — functions the `api` Edge Function calls through PostgREST (RPC).
-- Each call is one transaction, runs as the signed-in user (RLS applies), and returns
-- JSON. Overlaps surface as SQLSTATE 23P01 with a JSON `detail` naming the clash.
-- Safe to re-run. Run db/grants.sql afterwards.

-- ───────────────────────── helpers
create or replace function is_valid_tz(p_tz text) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select p_tz is not null and exists (select 1 from pg_timezone_names where name = p_tz)
$$;

-- Raise the friendly clash error for a period, naming what is already there.
create or replace function raise_clash(p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns void
language plpgsql stable set search_path = public, pg_temp as $$
declare c record;
begin
  select * into c from find_clash(p_start, p_end, p_ignore) limit 1;
  raise exception 'That time is taken.' using errcode = '23P01',
    detail = coalesce(jsonb_build_object('id', c.id, 'title', c.title, 'kind', c.kind,
                                         'starts_at', c.starts_at, 'ends_at', c.ends_at)::text, '{}');
end $$;

create or replace function block_json(b calendar_blocks) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', b.id, 'kind', b.kind, 'goal_id', b.goal_id, 'commitment_id', b.commitment_id,
    'title', b.title, 'starts_at', lower(b.period), 'ends_at', upper(b.period),
    'slot_start', b.slot_start, 'status', b.status, 'minutes_done', b.minutes_done,
    'planned_min', b.planned_min, 'rating', b.rating, 'note', b.note,
    'lead_min', b.lead_min, 'call_lead_min', b.call_lead_min,
    'started_at', b.started_at, 'finished_at', b.finished_at, 'created_by', b.created_by)
$$;

-- ───────────────────────── profile + everything the app shows, in one round trip
create or replace function ensure_profile(p_display_name text default '', p_timezone text default null)
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user(); v profiles;
begin
  select * into v from profiles where user_id = v_uid;
  if found then
    return to_jsonb(v);
  end if;
  insert into profiles (user_id, display_name, timezone)
  values (v_uid, left(coalesce(p_display_name, ''), 80),
          case when is_valid_tz(p_timezone) then p_timezone else 'Asia/Karachi' end)
  on conflict (user_id) do nothing;
  select * into v from profiles where user_id = v_uid;
  return to_jsonb(v);
end $$;

-- Marks missed sessions, keeps the 14-day horizon filled, then returns the profile,
-- goals (with plan, rhythm and progress), commitments (no one-offs of over a month ago),
-- reminders still to come, blocks in
-- [p_from, p_to), generator conflicts and the current streak.
create or replace function app_state(p_from timestamptz, p_to timestamptz,
                                     p_display_name text default '', p_timezone text default null)
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid       text := require_user();
  v_profile   jsonb;
  v_conflicts jsonb;
  v_streak    record;
begin
  v_profile := ensure_profile(p_display_name, p_timezone);
  perform mark_my_missed();
  select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_conflicts from generate_blocks(14) c;
  select * into v_streak from my_streak();

  return jsonb_build_object(
    'now', now(),
    'profile', v_profile,
    'goals', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', g.id, 'title', g.title, 'why', g.why, 'start_date', g.start_date, 'deadline', g.deadline,
               'status', g.status, 'created_at', g.created_at,
               'rule', (select to_jsonb(r) - 'user_id' from schedule_rules r where r.goal_id = g.id),
               'milestones', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'id', m.id, 'position', m.position, 'title', m.title, 'done_at', m.done_at)
                               order by m.position), '[]')
                              from milestones m where m.goal_id = g.id),
               'sessions_done', (select count(*) from calendar_blocks b where b.goal_id = g.id and b.status = 'done'),
               'minutes_done', (select coalesce(sum(b.minutes_done), 0) from calendar_blocks b where b.goal_id = g.id and b.status = 'done'))
             order by g.created_at), '[]')
        from goals g where g.user_id = v_uid),
    'commitments', (
      select coalesce(jsonb_agg(to_jsonb(c) - 'user_id' order by c.created_at), '[]')
        from commitments c
       where c.user_id = v_uid and c.deleted_at is null
         and (c.one_off_date is null or c.one_off_date > (now() at time zone my_tz())::date - 31)),
    'reminders', (
      select coalesce(jsonb_agg(to_jsonb(r) - 'user_id' order by r.at_time, r.created_at), '[]')
        from reminders r
       where r.user_id = v_uid and (r.on_date is null or r.on_date >= (now() at time zone my_tz())::date)),
    'blocks', (
      select coalesce(jsonb_agg(block_json(b) order by lower(b.period)), '[]')
        from calendar_blocks b
       where b.user_id = v_uid and b.period && tstzrange(p_from, p_to, '[)')),
    'conflicts', v_conflicts,
    'streak', jsonb_build_object('count', coalesce(v_streak.streak, 0), 'since', v_streak.since));
end $$;

create or replace function list_blocks(p_from timestamptz, p_to timestamptz, p_goal uuid default null)
returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(block_json(b) order by lower(b.period)), '[]')
    from calendar_blocks b
   where b.user_id = current_uid() and b.period && tstzrange(p_from, p_to, '[)')
     and (p_goal is null or b.goal_id = p_goal)
$$;

-- Most recent finished sessions of a goal (Goal detail › Recent sessions).
create or replace function recent_sessions(p_goal uuid, p_limit int default 10)
returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x.j order by x.st desc), '[]') from (
    select block_json(b) as j, lower(b.period) as st
      from calendar_blocks b
     where b.user_id = current_uid() and b.goal_id = p_goal and lower(b.period) <= now()
       and b.status in ('done', 'missed', 'skipped', 'in_progress')
     order by lower(b.period) desc
     limit least(greatest(p_limit, 1), 50)) x
$$;

create or replace function update_profile(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user(); v_old profiles; v profiles;
begin
  select * into v_old from profiles where user_id = v_uid;
  if not found then
    perform ensure_profile();
    select * into v_old from profiles where user_id = v_uid;
  end if;
  if p ? 'timezone' and not is_valid_tz(p ->> 'timezone') then
    raise exception 'Unknown time zone' using errcode = '22023';
  end if;
  update profiles set
    display_name          = case when p ? 'display_name' then left(coalesce(p ->> 'display_name', ''), 80) else display_name end,
    timezone              = case when p ? 'timezone' then p ->> 'timezone' else timezone end,
    language              = case when p ? 'language' then p ->> 'language' else language end,
    default_lead_min      = case when p ? 'default_lead_min' then (p ->> 'default_lead_min')::int else default_lead_min end,
    default_call_min      = case when p ? 'default_call_min' then (p ->> 'default_call_min')::int else default_call_min end,
    call_for              = case when p ? 'call_for' then p ->> 'call_for' else call_for end,
    call_mode             = case when p ? 'call_mode' then p ->> 'call_mode' else call_mode end,
    daily_call_at         = case when p ? 'daily_call_at' then (p ->> 'daily_call_at')::time else daily_call_at end,
    evening_at            = case when p ? 'evening_at' then (p ->> 'evening_at')::time else evening_at end,
    weekly_target_min     = case when p ? 'weekly_target_min' then (p ->> 'weekly_target_min')::int else weekly_target_min end,
    quiet_start           = case when p ? 'quiet_start' then (p ->> 'quiet_start')::time else quiet_start end,
    quiet_end             = case when p ? 'quiet_end' then (p ->> 'quiet_end')::time else quiet_end end,
    briefing_at           = case when p ? 'briefing_at' then (p ->> 'briefing_at')::time else briefing_at end,
    theme                 = case when p ? 'theme' then p ->> 'theme' else theme end,
    notifications_enabled = case when p ? 'notifications_enabled' then (p ->> 'notifications_enabled')::boolean else notifications_enabled end,
    hide_titles           = case when p ? 'hide_titles' then (p ->> 'hide_titles')::boolean else hide_titles end,
    speak_replies         = case when p ? 'speak_replies' then (p ->> 'speak_replies')::boolean else speak_replies end,
    assistant_auto_apply  = case when p ? 'assistant_auto_apply' then (p ->> 'assistant_auto_apply')::boolean else assistant_auto_apply end,
    onboarded_at          = case when (p ->> 'onboarded')::boolean is true then coalesce(onboarded_at, now()) else onboarded_at end
  where user_id = v_uid
  returning * into v;

  -- A new time zone moves every future generated block to the same local times.
  if v.timezone is distinct from v_old.timezone then
    delete from calendar_blocks b
     where b.user_id = v_uid and b.status = 'planned' and b.created_by = 'generator'
       and lower(b.period) = b.slot_start and lower(b.period) > now();
    perform generate_blocks(14);
  end if;
  return to_jsonb(v);
end $$;

-- ───────────────────────── goals
-- p = {title, why, start_date?, deadline, milestones:[{title}],
--      rule:{weekdays,start_time,duration_min,lead_min?,call_lead_min?}}
-- Without lead_min or call_lead_min, the goal's sessions use the profile's default times.
create or replace function create_goal(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid   text := require_user();
  v_goal  uuid;
  v_start date := nullif(p ->> 'start_date', '')::date;
  i       int := 0;
  m       jsonb;
begin
  if (p ->> 'deadline')::date <= (now() at time zone my_tz())::date then
    raise exception 'The deadline must be tomorrow or later.' using errcode = '22023';
  end if;
  if v_start > (p ->> 'deadline')::date then
    raise exception 'The start date must be on or before the deadline.' using errcode = '22023';
  end if;
  insert into goals (user_id, title, why, start_date, deadline)
  values (v_uid, btrim(p ->> 'title'), nullif(btrim(coalesce(p ->> 'why', '')), ''), v_start, (p ->> 'deadline')::date)
  returning id into v_goal;

  for m in select value from jsonb_array_elements(coalesce(p -> 'milestones', '[]')) loop
    continue when btrim(coalesce(m ->> 'title', '')) = '';
    insert into milestones (user_id, goal_id, position, title) values (v_uid, v_goal, i, btrim(m ->> 'title'));
    i := i + 1;
  end loop;

  insert into schedule_rules (goal_id, user_id, weekdays, start_time, duration_min, lead_min, call_lead_min)
  values (v_goal, v_uid,
          (select array_agg(distinct x::smallint order by x::smallint) from jsonb_array_elements_text(p -> 'rule' -> 'weekdays') x),
          (p -> 'rule' ->> 'start_time')::time,
          (p -> 'rule' ->> 'duration_min')::int,
          (p -> 'rule' ->> 'lead_min')::int,
          (p -> 'rule' ->> 'call_lead_min')::int);

  return jsonb_build_object(
    'goal_id', v_goal,
    'conflicts', (select coalesce(jsonb_agg(to_jsonb(c)), '[]') from generate_blocks(14, v_goal) c));
end $$;

-- p may hold title, why, start_date (null: right away), deadline, status. New dates
-- regenerate future sessions.
create or replace function update_goal(p_goal uuid, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid       text := require_user();
  v_old       goals;
  v_new       goals;
  v_start     date;
  v_deadline  date;
  v_conflicts jsonb := '[]';
begin
  select * into v_old from goals where id = p_goal and user_id = v_uid for update;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  v_start := case when p ? 'start_date' then nullif(p ->> 'start_date', '')::date else v_old.start_date end;
  v_deadline := case when p ? 'deadline' then (p ->> 'deadline')::date else v_old.deadline end;
  if v_start > v_deadline then
    raise exception 'The start date must be on or before the deadline.' using errcode = '22023';
  end if;
  update goals set
    title      = case when p ? 'title' then btrim(p ->> 'title') else title end,
    why        = case when p ? 'why' then nullif(btrim(coalesce(p ->> 'why', '')), '') else why end,
    start_date = v_start,
    deadline   = v_deadline
  where id = p_goal
  returning * into v_new;

  if p ? 'status' and p ->> 'status' is distinct from v_old.status then
    select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_conflicts from set_goal_status(p_goal, p ->> 'status') c;
  elsif v_new.deadline is distinct from v_old.deadline or v_new.start_date is distinct from v_old.start_date then
    -- sessions outside the new dates go; days newly inside them get sessions
    delete from calendar_blocks b
     where b.user_id = v_uid and b.goal_id = p_goal and b.status in ('planned', 'snoozed')
       and lower(b.period) > now()
       and ((lower(b.period) at time zone my_tz())::date > v_new.deadline
            or (lower(b.period) at time zone my_tz())::date < v_new.start_date);
    select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_conflicts from regenerate_goal(p_goal) c;
  end if;
  return jsonb_build_object('goal_id', p_goal, 'conflicts', v_conflicts);
end $$;

-- Only the keys in p change; a null lead_min or call_lead_min goes back to the profile's
-- default. The sessions are booked again only when their days, time or length change.
create or replace function update_rule(p_goal uuid, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid       text := require_user();
  v_old       schedule_rules;
  v_new       schedule_rules;
  v_conflicts jsonb := '[]';
begin
  select * into v_old from schedule_rules where goal_id = p_goal and user_id = v_uid for update;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  update schedule_rules set
    weekdays      = coalesce((select array_agg(distinct x::smallint order by x::smallint) from jsonb_array_elements_text(p -> 'weekdays') x), weekdays),
    start_time    = coalesce((p ->> 'start_time')::time, start_time),
    duration_min  = coalesce((p ->> 'duration_min')::int, duration_min),
    lead_min      = case when p ? 'lead_min' then (p ->> 'lead_min')::int else lead_min end,
    call_lead_min = case when p ? 'call_lead_min' then (p ->> 'call_lead_min')::int else call_lead_min end
  where goal_id = p_goal
  returning * into v_new;
  if (v_new.weekdays, v_new.start_time, v_new.duration_min) is distinct from (v_old.weekdays, v_old.start_time, v_old.duration_min) then
    select coalesce(jsonb_agg(to_jsonb(c)), '[]') into v_conflicts from regenerate_goal(p_goal) c;
  end if;
  return jsonb_build_object('goal_id', p_goal, 'conflicts', v_conflicts);
end $$;

-- Replace the plan with p_items = [{id?, title, done?}] in order. Kept ids keep their
-- done state unless `done` says otherwise.
create or replace function replace_milestones(p_goal uuid, p_items jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid  text := require_user();
  i      int := 0;
  m      jsonb;
  v_keep uuid[] := '{}';
  v_id   uuid;
begin
  perform 1 from goals where id = p_goal and user_id = v_uid;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  set constraints milestones_goal_position deferred;
  for m in select value from jsonb_array_elements(coalesce(p_items, '[]')) loop
    continue when btrim(coalesce(m ->> 'title', '')) = '';
    v_id := null;
    if m ? 'id' and m ->> 'id' is not null then
      update milestones set position = i, title = btrim(m ->> 'title'),
             done_at = case when m ? 'done' then case when (m ->> 'done')::boolean then coalesce(done_at, now()) end else done_at end
       where id = (m ->> 'id')::uuid and goal_id = p_goal
      returning id into v_id;
    end if;
    if v_id is null then
      insert into milestones (user_id, goal_id, position, title, done_at)
      values (v_uid, p_goal, i, btrim(m ->> 'title'), case when (m ->> 'done')::boolean then now() end)
      returning id into v_id;
    end if;
    v_keep := v_keep || v_id;
    i := i + 1;
  end loop;
  delete from milestones where goal_id = p_goal and not (id = any (v_keep));
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'position', position, 'title', title, 'done_at', done_at)
                          order by position), '[]') from milestones where goal_id = p_goal);
end $$;

create or replace function set_milestone_done(p_id uuid, p_done boolean) returns jsonb
language sql volatile security invoker set search_path = public, pg_temp as $$
  update milestones set done_at = case when p_done then coalesce(done_at, now()) end
   where id = p_id and user_id = current_uid()
  returning jsonb_build_object('id', id, 'done_at', done_at)
$$;

create or replace function delete_goal(p_goal uuid) returns jsonb
language sql volatile security invoker set search_path = public, pg_temp as $$
  delete from goals where id = p_goal and user_id = current_uid() returning jsonb_build_object('deleted', id)
$$;

-- ───────────────────────── clash checks for proposed slots
-- p_slots = [{starts_at, ends_at}] → [{index, clash:{id,title,kind,starts_at,ends_at}|null}]
create or replace function check_slots(p_slots jsonb, p_ignore_goal uuid default null,
                                       p_ignore_commitment uuid default null, p_ignore_ids uuid[] default '{}')
returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'index', s.ord - 1,
           'clash', (select to_jsonb(c) from find_clashes((s.value ->> 'starts_at')::timestamptz,
                                                          (s.value ->> 'ends_at')::timestamptz,
                                                          p_ignore_ids, p_ignore_goal, p_ignore_commitment) c limit 1))
         order by s.ord), '[]')
    from jsonb_array_elements(coalesce(p_slots, '[]')) with ordinality as s(value, ord)
$$;

-- ───────────────────────── commitments
-- p = {id?, title, note?, focus?, weekdays[], start_time, duration_min, one_off_date?, starts_on?,
--      lead_min?, call_lead_min?}
-- Saves and books the next 14 days in one go; any clash rolls it all back (23P01). An edit
-- that keeps the days, time and length leaves the booked occurrences where they are, also
-- the ones moved by hand.
create or replace function save_commitment(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid  text := require_user();
  v_id   uuid := (p ->> 'id')::uuid;
  v_days smallint[] := coalesce((select array_agg(distinct x::smallint order by x::smallint)
                                  from jsonb_array_elements_text(p -> 'weekdays') x), '{}');
  v_old  commitments;
  v_new  commitments;
  c      gen_conflict;
begin
  if v_id is null then
    insert into commitments (user_id, title, note, focus, weekdays, start_time, duration_min, one_off_date, starts_on,
                             lead_min, call_lead_min)
    values (v_uid, btrim(p ->> 'title'), nullif(btrim(coalesce(p ->> 'note', '')), ''),
            coalesce((p ->> 'focus')::boolean, false), v_days, (p ->> 'start_time')::time, (p ->> 'duration_min')::int,
            (p ->> 'one_off_date')::date,
            coalesce((p ->> 'starts_on')::date, case when (p ->> 'one_off_date') is null then (now() at time zone my_tz())::date end),
            (p ->> 'lead_min')::int, (p ->> 'call_lead_min')::int)
    returning id into v_id;
  else
    select * into v_old from commitments where id = v_id and user_id = v_uid and deleted_at is null for update;
    if not found then
      raise exception 'commitment not found' using errcode = 'P0002';
    end if;
    update commitments set
      title = btrim(p ->> 'title'), weekdays = v_days, start_time = (p ->> 'start_time')::time,
      duration_min = (p ->> 'duration_min')::int, one_off_date = (p ->> 'one_off_date')::date,
      starts_on = coalesce((p ->> 'starts_on')::date, starts_on),
      note = case when p ? 'note' then nullif(btrim(coalesce(p ->> 'note', '')), '') else note end,
      focus = case when p ? 'focus' then (p ->> 'focus')::boolean else focus end,
      lead_min = case when p ? 'lead_min' then (p ->> 'lead_min')::int else lead_min end,
      call_lead_min = case when p ? 'call_lead_min' then (p ->> 'call_lead_min')::int else call_lead_min end
    where id = v_id
    returning * into v_new;
    if (v_new.weekdays, v_new.start_time, v_new.duration_min, v_new.one_off_date, v_new.starts_on)
       is not distinct from
       (v_old.weekdays, v_old.start_time, v_old.duration_min, v_old.one_off_date, v_old.starts_on) then
      return jsonb_build_object('commitment_id', v_id);
    end if;
    delete from calendar_blocks b
     where b.user_id = v_uid and b.commitment_id = v_id and b.status in ('planned', 'snoozed') and lower(b.period) > now();
  end if;

  -- a one-off past the 14-day horizon is booked (and checked) right away too
  select * into c from generate_blocks(greatest(14, (p ->> 'one_off_date')::date - (now() at time zone my_tz())::date + 1),
                                       null, v_id) limit 1;
  if c.kind is not null then
    raise exception 'That time is taken.' using errcode = '23P01',
      detail = jsonb_build_object('id', c.clash_id, 'title', c.clash_title,
                                  'starts_at', c.clash_starts_at, 'ends_at', c.clash_ends_at,
                                  'slot_starts_at', c.starts_at, 'slot_ends_at', c.ends_at)::text;
  end if;
  return jsonb_build_object('commitment_id', v_id);
end $$;

-- Something planned once goes completely. A weekly series ends today: all its coming times go,
-- and what was done (or is running) stays in the calendar and in Insights.
create or replace function delete_commitment(p_id uuid) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare c commitments;
begin
  select * into c from commitments where id = p_id and user_id = require_user() and deleted_at is null for update;
  if not found then
    return null;
  end if;
  delete from calendar_blocks
   where commitment_id = c.id
     and (c.one_off_date is not null or (upper(period) > now() and status not in ('done', 'in_progress')));
  if exists (select 1 from calendar_blocks where commitment_id = c.id) then
    update commitments set deleted_at = now() where id = c.id;
  else
    delete from commitments where id = c.id;
  end if;
  return jsonb_build_object('deleted', c.id);
end $$;

-- ───────────────────────── reminders ("call me at 5", "every morning tell me my day")
-- p = {id?, title, about: note|schedule, mode: call|notify, at_time, on_date? | weekdays[],
--      lead_min?, call_lead_min? (null: the usual times), enabled?}
create or replace function save_reminder(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid  text := require_user();
  v_days smallint[] := coalesce((select array_agg(distinct x::smallint order by x::smallint)
                                  from jsonb_array_elements_text(p -> 'weekdays') x), '{}');
  v_date date := nullif(p ->> 'on_date', '')::date;
  v      reminders;
begin
  if v_date is not null and (v_date + (p ->> 'at_time')::time) <= (now() at time zone my_tz()) then
    raise exception 'Pick a time that has not passed yet.' using errcode = '22023';
  end if;
  if v_date is not null then
    v_days := '{}';
  end if;
  if p ->> 'id' is null then
    insert into reminders (user_id, title, about, mode, at_time, on_date, weekdays, lead_min, call_lead_min, enabled)
    values (v_uid, btrim(p ->> 'title'), coalesce(p ->> 'about', 'note'), coalesce(p ->> 'mode', 'call'),
            (p ->> 'at_time')::time, v_date, v_days, (p ->> 'lead_min')::int, (p ->> 'call_lead_min')::int,
            coalesce((p ->> 'enabled')::boolean, true))
    returning * into v;
  else
    update reminders set
      title = btrim(p ->> 'title'), about = coalesce(p ->> 'about', about), mode = coalesce(p ->> 'mode', mode),
      at_time = (p ->> 'at_time')::time, on_date = v_date, weekdays = v_days,
      lead_min = case when p ? 'lead_min' then (p ->> 'lead_min')::int else lead_min end,
      call_lead_min = case when p ? 'call_lead_min' then (p ->> 'call_lead_min')::int else call_lead_min end,
      enabled = coalesce((p ->> 'enabled')::boolean, enabled)
    where id = (p ->> 'id')::uuid and user_id = v_uid
    returning * into v;
    if not found then
      raise exception 'reminder not found' using errcode = 'P0002';
    end if;
  end if;
  return to_jsonb(v) - 'user_id';
end $$;

create or replace function delete_reminder(p_id uuid) returns jsonb
language sql volatile security invoker set search_path = public, pg_temp as $$
  delete from reminders where id = p_id and user_id = current_uid() returning jsonb_build_object('deleted', id)
$$;

-- ───────────────────────── session actions
-- p_action: start | finish {minutes?, rating?, note?} | skip {reason?} | snooze {minutes?} |
--           move {starts_at} | extend {minutes} | cancel | restore {status?, period?} |
--           alerts {lead_min?, call_lead_min?} | note {note}
-- The calendar follows what really happens: a session started early or late moves to when it
-- was started, one finished early gives the rest of its time back, and a snooze that would
-- run into the next thing keeps the planned end. planned_min remembers the planned length.
-- Every action may carry `at`, when it was really done (the phone may only reach the server
-- later), and `key`, its own id: the same one sent again changes nothing.
create or replace function block_action(p_id uuid, p_action text, p jsonb default '{}')
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid text := require_user();
  b     calendar_blocks;
  v_len interval;
  v_min int;
  v_new timestamptz;
  v_at  timestamptz := greatest(now() - interval '3 days', least(now(), coalesce((p ->> 'at')::timestamptz, now())));
begin
  select * into b from calendar_blocks where id = p_id and user_id = v_uid for update;
  if not found then
    raise exception 'session not found' using errcode = 'P0002';
  end if;
  if b.action_key = p ->> 'key' then
    return block_json(b);
  end if;
  v_len := upper(b.period) - lower(b.period);
  v_min := (extract(epoch from v_len) / 60)::int;

  case p_action
    when 'start' then
      if b.kind <> 'session' then
        raise exception 'Only focus sessions can be started.' using errcode = '22023';
      end if;
      if b.status <> 'in_progress' and abs(extract(epoch from v_at - lower(b.period))) > 60 then
        begin
          update calendar_blocks set period = tstzrange(v_at, v_at + v_len, '[)') where id = p_id;
        exception when exclusion_violation then
          -- something follows: start now and end as planned (or, past its end, leave it be)
          if v_at > lower(b.period) and v_at < upper(b.period) - interval '1 minute' then
            update calendar_blocks set period = tstzrange(v_at, upper(b.period), '[)') where id = p_id;
          end if;
        end;
      end if;
      update calendar_blocks
         set status = 'in_progress', planned_min = coalesce(planned_min, v_min),
             started_at = case when b.status = 'in_progress' then coalesce(started_at, v_at) else v_at end,
             finished_at = null, minutes_done = null
       where id = p_id returning * into b;
    when 'finish' then
      update calendar_blocks
         set status = 'done', finished_at = v_at, planned_min = coalesce(planned_min, v_min),
             minutes_done = greatest(0, least(1440, coalesce((p ->> 'minutes')::int,
                              case when b.status = 'in_progress' and started_at is not null
                                   then least(v_min, round(extract(epoch from v_at - started_at) / 60)::int) else v_min end))),
             rating = coalesce((p ->> 'rating')::smallint, rating),
             note = case when p ? 'note' then nullif(left(btrim(coalesce(p ->> 'note', '')), 280), '') else note end,
             period = case when v_at >= lower(period) and v_at < upper(period)
                           then tstzrange(lower(period), greatest(v_at, lower(period) + interval '1 second'), '[)') else period end
       where id = p_id returning * into b;
    when 'skip' then
      update calendar_blocks set status = 'skipped', note = nullif(left(coalesce(p ->> 'reason', ''), 280), '')
       where id = p_id returning * into b;
    when 'cancel' then
      update calendar_blocks set status = 'cancelled' where id = p_id returning * into b;
    when 'snooze' then
      -- a session that is already due is pushed from now, not from its old start
      v_new := greatest(lower(b.period), v_at) + make_interval(mins => coalesce((p ->> 'minutes')::int, 10));
      begin
        update calendar_blocks
           set period = tstzrange(v_new, v_new + v_len, '[)'), status = 'snoozed', started_at = null
         where id = p_id returning * into b;
      exception when exclusion_violation then
        if upper(b.period) - v_new < interval '10 minutes' then
          perform raise_clash(v_new, v_new + v_len, p_id);
        end if;
        update calendar_blocks
           set period = tstzrange(v_new, upper(b.period), '[)'), status = 'snoozed', started_at = null,
               planned_min = coalesce(planned_min, v_min)
         where id = p_id returning * into b;
      end;
    when 'move' then
      v_new := (p ->> 'starts_at')::timestamptz;
      if v_new is null then
        raise exception 'a new start time is needed' using errcode = '22023';
      end if;
      if v_new + v_len <= v_at then
        raise exception 'Pick a time that has not passed yet.' using errcode = '22023';
      end if;
      begin
        update calendar_blocks
           set period = tstzrange(v_new, v_new + v_len, '[)'), status = 'planned', started_at = null
         where id = p_id returning * into b;
      exception when exclusion_violation then
        perform raise_clash(v_new, v_new + v_len, p_id);
      end;
    when 'extend' then
      v_new := upper(b.period) + make_interval(mins => least(240, greatest(1, (p ->> 'minutes')::int)));
      begin
        update calendar_blocks
           set period = tstzrange(lower(b.period), v_new, '[)'), planned_min = coalesce(planned_min, v_min)
         where id = p_id returning * into b;
      exception when exclusion_violation then
        perform raise_clash(upper(b.period), v_new, p_id);
      end;
    when 'restore' then
      begin
        update calendar_blocks
           set status = coalesce(p ->> 'status', 'planned'),
               period = coalesce((p ->> 'period')::tstzrange, period),
               minutes_done = case when coalesce(p ->> 'status', 'planned') = 'done' then minutes_done end,
               started_at = case when coalesce(p ->> 'status', 'planned') in ('done', 'in_progress') then started_at end,
               finished_at = case when coalesce(p ->> 'status', 'planned') = 'done' then finished_at end
         where id = p_id returning * into b;
      exception when exclusion_violation then
        perform raise_clash(lower(coalesce((p ->> 'period')::tstzrange, b.period)),
                            upper(coalesce((p ->> 'period')::tstzrange, b.period)), p_id);
      end;
    when 'alerts' then
      update calendar_blocks
         set lead_min = case when p ? 'lead_min' then (p ->> 'lead_min')::int else lead_min end,
             call_lead_min = case when p ? 'call_lead_min' then (p ->> 'call_lead_min')::int else call_lead_min end
       where id = p_id returning * into b;
    when 'note' then
      update calendar_blocks set note = nullif(left(btrim(coalesce(p ->> 'note', '')), 280), '')
       where id = p_id returning * into b;
    else
      raise exception 'unknown action %', p_action using errcode = '22023';
  end case;
  if p ? 'key' then
    update calendar_blocks set action_key = left(p ->> 'key', 120) where id = p_id;
  end if;
  return block_json(b);
end $$;

-- One more session for a goal, outside its rhythm.
-- p = {goal_id, starts_at, minutes? (its usual length), lead_min?, call_lead_min?}
create or replace function add_session(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid   text := require_user();
  v_start timestamptz := (p ->> 'starts_at')::timestamptz;
  v_end   timestamptz;
  g       goals;
  b       calendar_blocks;
begin
  select * into g from goals where id = (p ->> 'goal_id')::uuid and user_id = v_uid;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  v_end := v_start + make_interval(mins => least(480, greatest(5, coalesce(
             (p ->> 'minutes')::int, (select r.duration_min from schedule_rules r where r.goal_id = g.id), 60))));
  if v_start is null or v_end <= now() then
    raise exception 'Pick a time that has not passed yet.' using errcode = '22023';
  end if;
  begin
    insert into calendar_blocks (user_id, kind, goal_id, title, period, lead_min, call_lead_min, created_by)
    values (v_uid, 'session', g.id, g.title, tstzrange(v_start, v_end, '[)'),
            (p ->> 'lead_min')::int, (p ->> 'call_lead_min')::int, 'app')
    returning * into b;
  exception when exclusion_violation then
    perform raise_clash(v_start, v_end);
  end;
  return block_json(b);
end $$;

-- "Deep work, now": a session that starts this minute, for a goal or on its own.
-- p = {minutes, goal_id?, title?}
create or replace function start_focus(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid   text := require_user();
  v_tz    text := my_tz();
  v_min   int := least(480, greatest(5, coalesce((p ->> 'minutes')::int, 60)));
  v_end   timestamptz := now() + make_interval(mins => v_min);
  v_title text := left(coalesce(nullif(btrim(coalesce(p ->> 'title', '')), ''), 'Deep work'), 80);
  v_goal  uuid := (p ->> 'goal_id')::uuid;
  v_cm    uuid;
  b       calendar_blocks;
begin
  if v_goal is not null then
    select title into v_title from goals where id = v_goal and user_id = v_uid;
    if not found then
      raise exception 'goal not found' using errcode = 'P0002';
    end if;
  else
    insert into commitments (user_id, title, focus, start_time, duration_min, one_off_date)
    values (v_uid, v_title, true, date_trunc('minute', now() at time zone v_tz)::time, v_min, (now() at time zone v_tz)::date)
    returning id into v_cm;
  end if;
  begin
    insert into calendar_blocks (user_id, kind, goal_id, commitment_id, title, period, slot_start, status, planned_min, started_at)
    values (v_uid, 'session', v_goal, v_cm, v_title, tstzrange(now(), v_end, '[)'),
            case when v_cm is not null then now() end, 'in_progress', v_min, now())
    returning * into b;
  exception when exclusion_violation then
    perform raise_clash(now(), v_end);
  end;
  return block_json(b);
end $$;

-- ───────────────────────── the phone
-- A push token moves to whoever signs in on that phone last.
create or replace function register_device(p_token text, p_platform text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  delete from devices where fcm_token = p_token and user_id <> v_uid;
  insert into devices (user_id, fcm_token, platform) values (v_uid, p_token, p_platform)
  on conflict (fcm_token) do update set updated_at = now(), platform = excluded.platform;
  return jsonb_build_object('registered', true);
end $$;

create or replace function unregister_device(p_token text) returns jsonb
language sql volatile security invoker set search_path = public, pg_temp as $$
  delete from devices where fcm_token = p_token and user_id = current_uid()
  returning jsonb_build_object('removed', true)
$$;

-- The alarms the phone has set, so the server can nudge it when one is due (a second way to
-- ring if the phone's battery saver dropped the alarm). Replaces the ones not sent yet.
-- p_alarms = [{id, kind: notify|call, at}]
create or replace function sync_alarms(p_alarms jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user(); n int;
begin
  delete from phone_alarms where user_id = v_uid and (sent_at is null or at < now() - interval '2 days');
  insert into phone_alarms (user_id, alarm_id, kind, at)
  select v_uid, left(x ->> 'id', 120), x ->> 'kind', (x ->> 'at')::timestamptz
    from jsonb_array_elements(coalesce(p_alarms, '[]')) with ordinality as t(x, ord)
   where (x ->> 'at')::timestamptz > now() and (x ->> 'at')::timestamptz < now() + interval '16 days' and ord <= 400
  on conflict (user_id, alarm_id) do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('alarms', n);
end $$;

-- What the phone says about itself: its permissions and what its last alarms did.
create or replace function report_phone(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  insert into phone_status (user_id, app_version, model, os_version, checks, log)
  values (v_uid, left(p ->> 'app_version', 40), left(p ->> 'model', 80), left(p ->> 'os_version', 40),
          coalesce(p -> 'checks', '{}'), coalesce(p -> 'log', '[]'))
  on conflict (user_id) do update
     set app_version = excluded.app_version, model = excluded.model, os_version = excluded.os_version,
         checks = excluded.checks, log = excluded.log, updated_at = now();
  return jsonb_build_object('saved', true);
end $$;

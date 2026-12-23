-- DeepWork — database functions. Safe to re-run (create or replace).
--
-- User-facing functions are SECURITY INVOKER, so RLS applies, and they also filter on
-- current_uid() explicitly. The few SECURITY DEFINER functions are listed at the end;
-- each one either acts only on current_uid() or is a worker_* function that only the
-- server itself (service_role, pg_cron) may run. db/grants.sql sets who may call what.

-- ───────────────────────── types
do $$
begin
  if not exists (select 1 from pg_type where typname = 'gen_conflict') then
    create type gen_conflict as (
      kind            text,         -- 'session' | 'commitment'
      ref_id          uuid,         -- goal id or commitment id
      title           text,
      starts_at       timestamptz,
      ends_at         timestamptz,
      clash_id        uuid,
      clash_title     text,
      clash_starts_at timestamptz,
      clash_ends_at   timestamptz
    );
  end if;
end $$;

-- ───────────────────────── small helpers
create or replace function require_user() returns text
language plpgsql stable set search_path = public, pg_temp as $$
declare v text := current_uid();
begin
  if v is null or v = '' then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  return v;
end $$;

create or replace function my_tz() returns text
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select timezone from profiles where user_id = current_uid()), 'Asia/Karachi')
$$;

-- True when [p_start, p_end) touches the quiet window (which may wrap midnight).
create or replace function in_quiet_hours(p_start timestamptz, p_end timestamptz,
                                          p_tz text, p_qs time, p_qe time) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select case when p_qs = p_qe then false else exists (
    select 1
      from generate_series((p_start at time zone p_tz)::date - 1,
                           (p_end at time zone p_tz)::date, interval '1 day') d
     where tsrange(d::date + p_qs,
                   case when p_qs > p_qe then (d::date + 1) + p_qe else d::date + p_qe end, '[)')
        && tsrange(p_start at time zone p_tz, p_end at time zone p_tz, '[)')
  ) end
$$;

-- ───────────────────────── clash checks used by the UI and the assistant
create or replace function find_clash(p_start timestamptz, p_end timestamptz, p_ignore uuid default null)
returns table (id uuid, title text, kind text, starts_at timestamptz, ends_at timestamptz)
language sql stable security invoker set search_path = public, pg_temp as $$
  select b.id, b.title, b.kind, lower(b.period), upper(b.period)
    from calendar_blocks b
   where b.user_id = current_uid()
     and b.status not in ('cancelled', 'skipped')
     and b.period && tstzrange(p_start, p_end, '[)')
     and (p_ignore is null or b.id <> p_ignore)
   order by lower(b.period)
   limit 3
$$;

-- Like find_clash, but can also ignore the blocks a change would replace:
-- a goal's future generated sessions (rule change) or a commitment's future occurrences.
create or replace function find_clashes(p_start timestamptz, p_end timestamptz,
                                        p_ignore_ids uuid[] default '{}',
                                        p_ignore_goal uuid default null,
                                        p_ignore_commitment uuid default null)
returns table (id uuid, title text, kind text, starts_at timestamptz, ends_at timestamptz)
language sql stable security invoker set search_path = public, pg_temp as $$
  select b.id, b.title, b.kind, lower(b.period), upper(b.period)
    from calendar_blocks b
   where b.user_id = current_uid()
     and b.status not in ('cancelled', 'skipped')
     and b.period && tstzrange(p_start, p_end, '[)')
     and not (b.id = any (coalesce(p_ignore_ids, '{}')))
     and not (p_ignore_goal is not null and b.goal_id = p_ignore_goal and b.status = 'planned'
              and b.created_by = 'generator' and lower(b.period) = b.slot_start and lower(b.period) > now())
     and not (p_ignore_commitment is not null and b.commitment_id = p_ignore_commitment
              and b.status = 'planned' and upper(b.period) > now())
   order by lower(b.period)
   limit 3
$$;

-- First free starts of at least p_duration_min between p_from and p_to, on a p_step_min
-- grid in local time, outside quiet hours.
create or replace function free_slots(p_duration_min int, p_from timestamptz, p_to timestamptz,
                                      p_limit int default 3, p_ignore uuid default null,
                                      p_step_min int default 30)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare
  v_uid  text := require_user();
  v_tz   text := 'Asia/Karachi';
  v_qs   time := '23:00';
  v_qe   time := '07:00';
  v_dur  interval := make_interval(mins => p_duration_min);
  v_step interval := make_interval(mins => greatest(p_step_min, 5));
  v_from timestamptz := greatest(p_from, now());
  s      timestamptz;
  n      int := 0;
begin
  select p.timezone, p.quiet_start, p.quiet_end into v_tz, v_qs, v_qe
    from profiles p where p.user_id = v_uid;
  v_tz := coalesce(v_tz, 'Asia/Karachi');
  v_qs := coalesce(v_qs, '23:00');
  v_qe := coalesce(v_qe, '07:00');
  -- round up to the grid, measured from local midnight
  s := date_bin(v_step, v_from + v_step - interval '1 microsecond',
                (date_trunc('day', v_from at time zone v_tz)) at time zone v_tz);
  while s < p_to and n < least(p_limit, 200) loop
    if not in_quiet_hours(s, s + v_dur, v_tz, v_qs, v_qe)
       and not exists (
         select 1 from calendar_blocks b
          where b.user_id = v_uid and b.status not in ('cancelled', 'skipped')
            and b.period && tstzrange(s, s + v_dur, '[)')
            and (p_ignore is null or b.id <> p_ignore)) then
      starts_at := s;
      ends_at := s + v_dur;
      n := n + 1;
      return next;
    end if;
    s := s + v_step;
  end loop;
end $$;

-- ───────────────────────── the generator
-- Expands commitments, then each active goal's weekly rule, into calendar_blocks for the
-- next p_days local days (sessions run from the goal's start date to its deadline). An existing
-- block for the same slot is left alone, even if it was moved, cancelled or done.
-- A slot that would overlap something is skipped and returned as a conflict; nothing is
-- ever double-booked (the no_overlap constraint is the final guard).
-- generate_blocks_for does the work for an explicit user, so the nightly worker can run it
-- without pretending to be them. Called as `authenticated` it is still bound by RLS, so it
-- can only ever write the caller's own rows.
create or replace function generate_blocks_for(p_uid text,
                                               p_days int default 14,
                                               p_goal uuid default null,
                                               p_commitment uuid default null,
                                               p_now timestamptz default now())
returns setof gen_conflict
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid   text := p_uid;
  v_tz    text := coalesce((select timezone from profiles where user_id = p_uid), 'Asia/Karachi');
  v_now   timestamptz := p_now;
  v_today date;
  r       record;
  d       date;
  s       timestamptz;
  e       timestamptz;
  c       record;
  out     gen_conflict;
begin
  if v_uid is null or v_uid = '' then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  v_today := (p_now at time zone v_tz)::date;

  -- 1) Commitments first: they are fixed.
  if p_goal is null then
    for r in
      select cm.* from commitments cm
       where cm.user_id = v_uid and cm.deleted_at is null and (p_commitment is null or cm.id = p_commitment)
       order by cm.created_at, cm.id
    loop
      for d in
        select x::date from generate_series(v_today, v_today + (p_days - 1), interval '1 day') x
      loop
        if r.one_off_date is not null then
          continue when d <> r.one_off_date;
        else
          continue when not (extract(dow from d)::smallint = any (r.weekdays));
          continue when r.starts_on is not null and d < r.starts_on;
        end if;
        s := (d + r.start_time) at time zone v_tz;
        e := s + make_interval(mins => r.duration_min);
        continue when e <= v_now;
        -- one occurrence per local day; a moved or cancelled one still counts
        continue when exists (select 1 from calendar_blocks b
                               where b.commitment_id = r.id
                                 and (b.slot_start at time zone v_tz)::date = d);
        begin
          insert into calendar_blocks (user_id, kind, commitment_id, title, period, slot_start, created_by)
          values (v_uid, case when r.focus then 'session' else 'commitment' end, r.id, r.title,
                  tstzrange(s, e, '[)'), s, 'generator');
        exception
          when unique_violation then null;
          when exclusion_violation then
            select b.id, b.title, lower(b.period) as ls, upper(b.period) as us into c
              from calendar_blocks b
             where b.user_id = v_uid and b.status not in ('cancelled', 'skipped')
               and b.period && tstzrange(s, e, '[)')
             order by lower(b.period) limit 1;
            out := ('commitment', r.id, r.title, s, e, c.id, c.title, c.ls, c.us);
            return next out;
        end;
      end loop;
    end loop;
  end if;

  -- 2) Sessions from each active goal's weekly rule, from its start date to its deadline.
  if p_commitment is null then
    for r in
      select g.id as goal_id, g.title, g.start_date, g.deadline, sr.weekdays, sr.start_time, sr.duration_min
        from goals g join schedule_rules sr on sr.goal_id = g.id
       where g.user_id = v_uid and g.status = 'active' and (p_goal is null or g.id = p_goal)
       order by g.created_at, g.id
    loop
      for d in
        select x::date from generate_series(greatest(v_today, r.start_date),
                                            least(r.deadline, v_today + (p_days - 1)),
                                            interval '1 day') x
      loop
        continue when not (extract(dow from d)::smallint = any (r.weekdays));
        s := (d + r.start_time) at time zone v_tz;
        e := s + make_interval(mins => r.duration_min);
        continue when s <= v_now;
        -- one rule session per local day; a moved, cancelled or done one still counts
        continue when exists (select 1 from calendar_blocks b
                               where b.goal_id = r.goal_id
                                 and (b.slot_start at time zone v_tz)::date = d);
        begin
          insert into calendar_blocks (user_id, kind, goal_id, title, period, slot_start, created_by)
          values (v_uid, 'session', r.goal_id, r.title, tstzrange(s, e, '[)'), s, 'generator');
        exception
          when unique_violation then null;
          when exclusion_violation then
            select b.id, b.title, lower(b.period) as ls, upper(b.period) as us into c
              from calendar_blocks b
             where b.user_id = v_uid and b.status not in ('cancelled', 'skipped')
               and b.period && tstzrange(s, e, '[)')
             order by lower(b.period) limit 1;
            out := ('session', r.goal_id, r.title, s, e, c.id, c.title, c.ls, c.us);
            return next out;
        end;
      end loop;
    end loop;
  end if;
end $$;

create or replace function generate_blocks(p_days int default 14,
                                           p_goal uuid default null,
                                           p_commitment uuid default null,
                                           p_now timestamptz default now())
returns setof gen_conflict
language sql volatile security invoker set search_path = public, pg_temp as $$
  select * from generate_blocks_for(require_user(), p_days, p_goal, p_commitment, p_now)
$$;

-- After a rule edit: drop only this goal's future, untouched generated sessions, then
-- regenerate. Moved, done, skipped or cancelled sessions are kept.
create or replace function regenerate_goal(p_goal uuid, p_days int default 14,
                                           p_now timestamptz default now())
returns setof gen_conflict
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  delete from calendar_blocks b
   where b.user_id = v_uid and b.goal_id = p_goal and b.kind = 'session'
     and b.status = 'planned' and b.created_by = 'generator'
     and lower(b.period) = b.slot_start and lower(b.period) > p_now;
  return query select * from generate_blocks(p_days, p_goal, null, p_now);
end $$;

-- After a commitment edit: drop its future planned occurrences, then regenerate.
create or replace function regenerate_commitment(p_commitment uuid, p_days int default 14,
                                                 p_now timestamptz default now())
returns setof gen_conflict
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  delete from calendar_blocks b
   where b.user_id = v_uid and b.commitment_id = p_commitment
     and b.status = 'planned' and lower(b.period) > p_now;
  return query select * from generate_blocks(p_days, null, p_commitment, p_now);
end $$;

-- Pausing or finishing a goal clears its future sessions; resuming regenerates them.
create or replace function set_goal_status(p_goal uuid, p_status text)
returns setof gen_conflict
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  update goals set status = p_status where id = p_goal and user_id = v_uid;
  if not found then
    raise exception 'goal not found' using errcode = 'P0002';
  end if;
  if p_status = 'active' then
    return query select * from generate_blocks(14, p_goal, null);
  else
    delete from calendar_blocks b
     where b.user_id = v_uid and b.goal_id = p_goal
       and b.status in ('planned', 'snoozed') and lower(b.period) > now();
  end if;
end $$;

-- Sessions that ended more than 30 minutes ago and were never started become missed.
-- Called on every block read so the Today card works even without the cron job.
create or replace function mark_my_missed() returns int
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare n int;
begin
  update calendar_blocks
     set status = 'missed'
   where user_id = current_uid() and kind = 'session'
     and status in ('planned', 'snoozed') and upper(period) + interval '30 minutes' < now();
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────────────────── stats for Insights
-- Consecutive sessions shown up for, counting back from the latest finished one.
create or replace function my_streak()
returns table (streak int, since timestamptz)
language sql stable security invoker set search_path = public, pg_temp as $$
  with s as (
    select status, lower(period) as st
      from calendar_blocks
     where user_id = current_uid() and kind = 'session'
       and status in ('done', 'missed', 'skipped') and lower(period) <= now()
  ), w as (
    select status, st,
           sum(case when status <> 'done' then 1 else 0 end) over (order by st desc) as breaks
      from s
  )
  select count(*)::int, min(st) from w where breaks = 0
$$;

-- What the last p_days looked like (whole local days, today is the last one): per day, per
-- start hour, per goal, the reasons given for skipping, how late sessions start, how they
-- felt, the longest streak.
create or replace function my_insights(p_days int default 84) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  with me as (
    select current_uid() as uid, my_tz() as tz
  ), s as (
    select b.*, lower(b.period) at time zone me.tz as local_start,
           case when b.status = 'done' then coalesce(b.minutes_done, 0) else 0 end as did,
           coalesce(b.planned_min, (extract(epoch from upper(b.period) - lower(b.period)) / 60)::int) as planned,
           coalesce(b.slot_start, lower(b.period)) as due
      from calendar_blocks b, me
     where b.user_id = me.uid and b.kind = 'session' and lower(b.period) <= now()
       and b.status in ('done', 'missed', 'skipped')
       and lower(b.period) >= (date_trunc('day', now() at time zone me.tz)
                               - make_interval(days => least(greatest(p_days, 7), 366) - 1)) at time zone me.tz
  ), runs as (
    select status, local_start,
           row_number() over (order by lower(period)) - row_number() over (partition by status = 'done' order by lower(period)) as grp
      from s
  )
  select jsonb_build_object(
    'days', p_days,
    'sessions', (select jsonb_build_object(
        'done', count(*) filter (where status = 'done'),
        'missed', count(*) filter (where status = 'missed'),
        'skipped', count(*) filter (where status = 'skipped'),
        'minutes', coalesce(sum(did), 0),
        'planned_minutes', coalesce(sum(planned), 0),
        'avg_rating', round(avg(rating) filter (where status = 'done'), 1),
        'avg_late_min', round((avg(greatest(0, least(120, extract(epoch from started_at - due) / 60)))
                                filter (where status = 'done' and started_at is not null))::numeric, 0)) from s),
    'by_day', (select coalesce(jsonb_agg(to_jsonb(x) order by x.day), '[]') from (
        select local_start::date as day, sum(did)::int as minutes,
               count(*) filter (where status = 'done')::int as done,
               count(*) filter (where status = 'missed')::int as missed,
               count(*) filter (where status = 'skipped')::int as skipped
          from s group by 1) x),
    'by_hour', (select coalesce(jsonb_agg(to_jsonb(x) order by x.hour), '[]') from (
        select extract(hour from local_start)::int as hour, sum(did)::int as minutes,
               count(*) filter (where status = 'done')::int as done,
               count(*) filter (where status <> 'done')::int as lost,
               round(avg(rating) filter (where status = 'done'), 1) as rating
          from s group by 1) x),
    'by_goal', (select coalesce(jsonb_agg(to_jsonb(x) order by x.minutes desc), '[]') from (
        select goal_id, case when goal_id is null then null else max(title) end as title, sum(did)::int as minutes,
               count(*) filter (where status = 'done')::int as done,
               count(*) filter (where status <> 'done')::int as lost
          from s group by goal_id) x),
    'reasons', (select coalesce(jsonb_agg(to_jsonb(x) order by x.times desc), '[]') from (
        select note as reason, count(*)::int as times
          from s where status = 'skipped' and note is not null group by note order by 2 desc limit 6) x),
    'longest_streak', (select coalesce(max(n), 0) from (
        select count(*)::int as n from runs where status = 'done' group by grp) x))
$$;

-- ───────────────────────── assistant apply / undo
-- The planner stores resolved actions (concrete UTC times, checked ids) in
-- assistant_runs.checks. Apply runs only the requested indexes whose status is 'ok',
-- in one transaction. Any overlap raises 23P01 and rolls everything back.
-- Order matches the planner's checks: cancels and deletes free their time first, then
-- moves, then rhythm changes, then adds.
create or replace function assistant_apply(p_run uuid, p_indexes int[])
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid      text := require_user();
  v_run      assistant_runs;
  a          jsonb;
  v_undo     jsonb := '[]'::jsonb;
  v_applied  jsonb := '[]'::jsonb;
  v_id       uuid;
  v_block    calendar_blocks;
  v_cm       commitments;
  v_rule     schedule_rules;
  v_reminder reminders;
  v_profile  profiles;
  v_days     smallint[];
begin
  select * into v_run from assistant_runs where id = p_run and user_id = v_uid for update;
  if not found then
    raise exception 'assistant run not found' using errcode = 'P0002';
  end if;
  if v_run.applied_at is not null then
    raise exception 'these changes were already applied' using errcode = 'P0001';
  end if;

  for a in
    select t.value from jsonb_array_elements(v_run.checks) with ordinality as t(value, ord)
     where (t.ord - 1)::int = any (p_indexes) and t.value ->> 'status' = 'ok'
     order by case t.value ->> 'type'
                when 'cancel_session' then 0 when 'delete_commitment' then 0 when 'delete_reminder' then 0
                when 'move_session' then 1 when 'update_rule' then 2 else 3 end,
              t.ord
  loop
    v_id := null;
    v_days := coalesce((select array_agg(x::smallint) from jsonb_array_elements_text(
                          case jsonb_typeof(a -> 'repeat_weekdays') when 'array' then a -> 'repeat_weekdays' else '[]' end) x), '{}');
    case a ->> 'type'
      when 'add_commitment' then
        insert into commitments (user_id, title, focus, weekdays, start_time, duration_min, one_off_date, starts_on,
                                 lead_min, call_lead_min, created_by)
        values (v_uid, a ->> 'title', coalesce((a ->> 'focus')::boolean, false), v_days,
                (a ->> 'local_start_time')::time, (a ->> 'duration_min')::int,
                case when cardinality(v_days) = 0 then (a ->> 'local_date')::date end,
                case when cardinality(v_days) > 0 then (a ->> 'local_date')::date end,
                (a ->> 'lead_min')::int, (a ->> 'call_lead_min')::int, 'assistant')
        returning id into v_id;
        -- a one-off past the 14-day horizon is booked right away too
        if exists (select 1 from generate_blocks(greatest(14, (a ->> 'local_date')::date
                                                              - (now() at time zone my_tz())::date + 1),
                                                 null, v_id)) then
          raise exception 'That time is taken.' using errcode = '23P01';
        end if;
        v_undo := v_undo || jsonb_build_object('op', 'delete_commitment', 'id', v_id);

      when 'add_session' then
        insert into calendar_blocks (user_id, kind, goal_id, title, period, lead_min, call_lead_min, created_by)
        select v_uid, 'session', g.id, g.title,
               tstzrange((a ->> 'starts_at')::timestamptz, (a ->> 'ends_at')::timestamptz, '[)'),
               (a ->> 'lead_min')::int, (a ->> 'call_lead_min')::int, 'assistant'
          from goals g where g.id = (a ->> 'goal_id')::uuid and g.user_id = v_uid
        returning id into v_id;
        if v_id is null then
          raise exception 'goal not found' using errcode = 'P0002';
        end if;
        v_undo := v_undo || jsonb_build_object('op', 'delete_block', 'id', v_id);

      when 'move_session' then
        select * into v_block from calendar_blocks
         where id = (a ->> 'session_id')::uuid and user_id = v_uid for update;
        if not found then
          raise exception 'session not found' using errcode = 'P0002';
        end if;
        update calendar_blocks
           set period = tstzrange((a ->> 'starts_at')::timestamptz, (a ->> 'ends_at')::timestamptz, '[)'),
               status = 'planned'
         where id = v_block.id;
        v_undo := v_undo || jsonb_build_object('op', 'restore_block', 'id', v_block.id,
                                               'period', v_block.period::text, 'status', v_block.status);
        v_id := v_block.id;

      when 'cancel_session' then
        select * into v_block from calendar_blocks
         where id = (a ->> 'session_id')::uuid and user_id = v_uid for update;
        if not found then
          raise exception 'session not found' using errcode = 'P0002';
        end if;
        update calendar_blocks set status = 'cancelled' where id = v_block.id;
        v_undo := v_undo || jsonb_build_object('op', 'restore_block', 'id', v_block.id,
                                               'period', v_block.period::text, 'status', v_block.status);
        v_id := v_block.id;

      when 'delete_commitment' then
        if a ->> 'scope' = 'one' then
          select * into v_block from calendar_blocks
           where id = (a ->> 'occurrence_id')::uuid and user_id = v_uid and commitment_id is not null for update;
          if not found then
            raise exception 'that occurrence was not found' using errcode = 'P0002';
          end if;
          update calendar_blocks set status = 'cancelled' where id = v_block.id;
          v_undo := v_undo || jsonb_build_object('op', 'restore_block', 'id', v_block.id,
                                                 'period', v_block.period::text, 'status', v_block.status);
          v_id := v_block.id;
        else
          select * into v_cm from commitments
           where id = (a ->> 'commitment_id')::uuid and user_id = v_uid and deleted_at is null for update;
          if not found then
            raise exception 'commitment not found' using errcode = 'P0002';
          end if;
          v_undo := v_undo || jsonb_build_object(
            'op', 'restore_commitment', 'row', to_jsonb(v_cm),
            'blocks', (select coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb)
                         from calendar_blocks b where b.commitment_id = v_cm.id));
          perform delete_commitment(v_cm.id);
          v_id := v_cm.id;
        end if;

      -- a weekly commitment gets new days, another time or length
      when 'update_rule' then
        if a ->> 'commitment_id' is not null then
          select * into v_cm from commitments
           where id = (a ->> 'commitment_id')::uuid and user_id = v_uid and deleted_at is null for update;
          if not found then
            raise exception 'commitment not found' using errcode = 'P0002';
          end if;
          v_undo := v_undo || jsonb_build_object(
            'op', 'restore_series', 'row', to_jsonb(v_cm),
            'blocks', (select coalesce(jsonb_agg(to_jsonb(b)), '[]'::jsonb) from calendar_blocks b
                        where b.commitment_id = v_cm.id and b.status in ('planned', 'snoozed') and lower(b.period) > now()));
          perform save_commitment(jsonb_build_object(
            'id', v_cm.id, 'title', v_cm.title,
            'weekdays', coalesce(a -> 'rule' -> 'weekdays', to_jsonb(v_cm.weekdays)),
            'start_time', coalesce(a -> 'rule' ->> 'start_time', v_cm.start_time::text),
            'duration_min', coalesce((a -> 'rule' ->> 'duration_min')::int, v_cm.duration_min)));
          v_applied := v_applied || jsonb_build_object('index', a -> 'index', 'type', a ->> 'type', 'id', v_cm.id);
          continue;
        end if;
        select * into v_rule from schedule_rules
         where goal_id = (a ->> 'goal_id')::uuid and user_id = v_uid for update;
        if not found then
          raise exception 'that goal has no rhythm yet' using errcode = 'P0002';
        end if;
        v_undo := v_undo || jsonb_build_object('op', 'restore_rule', 'row', to_jsonb(v_rule));
        update schedule_rules
           set weekdays      = coalesce((select array_agg(x::smallint) from jsonb_array_elements_text(a -> 'rule' -> 'weekdays') x), weekdays),
               start_time    = coalesce((a -> 'rule' ->> 'start_time')::time, start_time),
               duration_min  = coalesce((a -> 'rule' ->> 'duration_min')::int, duration_min),
               lead_min      = coalesce((a -> 'rule' ->> 'lead_min')::int, lead_min),
               call_lead_min = coalesce((a -> 'rule' ->> 'call_lead_min')::int, call_lead_min)
         where goal_id = v_rule.goal_id;
        if exists (select 1 from regenerate_goal(v_rule.goal_id)) then
          raise exception 'That time is taken.' using errcode = '23P01';
        end if;
        v_id := v_rule.goal_id;

      when 'add_goal' then
        v_id := (create_goal(jsonb_build_object(
                   'title', a ->> 'title', 'start_date', a ->> 'start_date', 'deadline', a ->> 'deadline',
                   'milestones', '[]'::jsonb, 'rule', a -> 'rule')) ->> 'goal_id')::uuid;
        update goals set created_by = 'assistant' where id = v_id;
        v_undo := v_undo || jsonb_build_object('op', 'delete_goal', 'id', v_id);

      when 'add_reminder' then
        insert into reminders (user_id, title, about, mode, at_time, on_date, weekdays, lead_min, call_lead_min, created_by)
        values (v_uid, a ->> 'title', coalesce(a ->> 'about', 'note'), coalesce(a ->> 'mode', 'call'),
                (a ->> 'local_start_time')::time,
                case when cardinality(v_days) = 0 then (a ->> 'local_date')::date end, v_days,
                (a ->> 'lead_min')::int, (a ->> 'call_lead_min')::int, 'assistant')
        returning id into v_id;
        v_undo := v_undo || jsonb_build_object('op', 'delete_reminder', 'id', v_id);

      when 'delete_reminder' then
        delete from reminders where id = (a ->> 'reminder_id')::uuid and user_id = v_uid returning * into v_reminder;
        if not found then
          raise exception 'reminder not found' using errcode = 'P0002';
        end if;
        v_id := v_reminder.id;
        v_undo := v_undo || jsonb_build_object('op', 'restore_reminder', 'row', to_jsonb(v_reminder));

      -- When to remind and call: for one item, a series, a goal, or everything by default.
      when 'set_alerts' then
        if a ->> 'session_id' is not null then
          select * into v_block from calendar_blocks where id = (a ->> 'session_id')::uuid and user_id = v_uid for update;
          if not found then
            raise exception 'session not found' using errcode = 'P0002';
          end if;
          v_id := v_block.id;
          v_undo := v_undo || jsonb_build_object('op', 'restore_alerts', 'on', 'block', 'id', v_id,
                                                 'lead_min', v_block.lead_min, 'call_lead_min', v_block.call_lead_min);
          update calendar_blocks set lead_min = coalesce((a ->> 'lead_min')::int, lead_min),
                 call_lead_min = coalesce((a ->> 'call_lead_min')::int, call_lead_min) where id = v_id;
        elsif a ->> 'goal_id' is not null then
          select * into v_rule from schedule_rules where goal_id = (a ->> 'goal_id')::uuid and user_id = v_uid for update;
          if not found then
            raise exception 'that goal has no rhythm yet' using errcode = 'P0002';
          end if;
          v_id := v_rule.goal_id;
          v_undo := v_undo || jsonb_build_object('op', 'restore_alerts', 'on', 'goal', 'id', v_id,
                                                 'lead_min', v_rule.lead_min, 'call_lead_min', v_rule.call_lead_min);
          update schedule_rules set lead_min = coalesce((a ->> 'lead_min')::int, lead_min),
                 call_lead_min = coalesce((a ->> 'call_lead_min')::int, call_lead_min) where goal_id = v_id;
        elsif a ->> 'commitment_id' is not null then
          select * into v_cm from commitments where id = (a ->> 'commitment_id')::uuid and user_id = v_uid for update;
          if not found then
            raise exception 'commitment not found' using errcode = 'P0002';
          end if;
          v_id := v_cm.id;
          v_undo := v_undo || jsonb_build_object('op', 'restore_alerts', 'on', 'commitment', 'id', v_id,
                                                 'lead_min', v_cm.lead_min, 'call_lead_min', v_cm.call_lead_min);
          update commitments set lead_min = coalesce((a ->> 'lead_min')::int, lead_min),
                 call_lead_min = coalesce((a ->> 'call_lead_min')::int, call_lead_min) where id = v_id;
        else
          select * into v_profile from profiles where user_id = v_uid for update;
          v_undo := v_undo || jsonb_build_object('op', 'restore_profile', 'row', to_jsonb(v_profile));
          update profiles set default_lead_min = coalesce((a ->> 'lead_min')::int, default_lead_min),
                 default_call_min = coalesce((a ->> 'call_lead_min')::int, default_call_min),
                 call_for = case when (a ->> 'call_lead_min')::int > 0 and call_for = 'off' then 'all' else call_for end
           where user_id = v_uid;
        end if;

      -- The call that tells the day, every day at this time (no time: stop it).
      when 'daily_call' then
        select * into v_profile from profiles where user_id = v_uid for update;
        v_undo := v_undo || jsonb_build_object('op', 'restore_profile', 'row', to_jsonb(v_profile));
        update profiles set daily_call_at = (a ->> 'local_start_time')::time where user_id = v_uid;

      else
        continue;  -- questions and answers carry no change
    end case;
    v_applied := v_applied || jsonb_build_object('index', a -> 'index', 'type', a ->> 'type', 'id', v_id);
  end loop;

  update assistant_runs
     set applied_at = now(),
         -- the app shows a 10 second undo bar; a little grace covers network time
         undo_until = now() + interval '12 seconds',
         undo_payload = v_undo
   where id = p_run;

  return jsonb_build_object('applied', v_applied, 'undo_until', now() + interval '12 seconds');
end $$;

create or replace function assistant_undo(p_run uuid)
returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare
  v_uid     text := require_user();
  v_run     assistant_runs;
  op        jsonb;
  v_rule    schedule_rules;
  v_cm      commitments;
  v_profile profiles;
begin
  select * into v_run from assistant_runs where id = p_run and user_id = v_uid for update;
  if not found then
    raise exception 'assistant run not found' using errcode = 'P0002';
  end if;
  if v_run.applied_at is null or v_run.undone_at is not null then
    raise exception 'nothing to undo' using errcode = 'P0001';
  end if;
  if now() > v_run.undo_until then
    raise exception 'the undo window has passed' using errcode = 'P0001';
  end if;

  for op in
    select t.value from jsonb_array_elements(v_run.undo_payload) with ordinality as t(value, ord)
     order by t.ord desc
  loop
    case op ->> 'op'
      when 'delete_commitment' then
        delete from commitments where id = (op ->> 'id')::uuid and user_id = v_uid;
      when 'delete_block' then
        delete from calendar_blocks where id = (op ->> 'id')::uuid and user_id = v_uid;
      when 'delete_goal' then
        delete from goals where id = (op ->> 'id')::uuid and user_id = v_uid;
      when 'delete_reminder' then
        delete from reminders where id = (op ->> 'id')::uuid and user_id = v_uid;
      when 'restore_block' then
        update calendar_blocks
           set period = (op ->> 'period')::tstzrange, status = op ->> 'status'
         where id = (op ->> 'id')::uuid and user_id = v_uid;
      when 'restore_commitment' then
        insert into commitments select * from jsonb_populate_record(null::commitments, op -> 'row')
          on conflict (id) do update set deleted_at = null;
        insert into calendar_blocks select * from jsonb_populate_recordset(null::calendar_blocks, op -> 'blocks')
          on conflict (id) do nothing;  -- what was done never went away
      when 'restore_series' then
        v_cm := jsonb_populate_record(null::commitments, op -> 'row');
        delete from calendar_blocks b where b.commitment_id = v_cm.id and b.user_id = v_uid
           and b.status in ('planned', 'snoozed') and lower(b.period) > now();
        update commitments set weekdays = v_cm.weekdays, start_time = v_cm.start_time, duration_min = v_cm.duration_min
         where id = v_cm.id and user_id = v_uid;
        insert into calendar_blocks select * from jsonb_populate_recordset(null::calendar_blocks, op -> 'blocks')
          on conflict (id) do nothing;
      when 'restore_reminder' then
        insert into reminders select * from jsonb_populate_record(null::reminders, op -> 'row');
      when 'restore_rule' then
        v_rule := jsonb_populate_record(null::schedule_rules, op -> 'row');
        update schedule_rules
           set weekdays = v_rule.weekdays, start_time = v_rule.start_time,
               duration_min = v_rule.duration_min, lead_min = v_rule.lead_min, call_lead_min = v_rule.call_lead_min
         where goal_id = v_rule.goal_id and user_id = v_uid;
        perform regenerate_goal(v_rule.goal_id);
      when 'restore_alerts' then
        case op ->> 'on'
          when 'block' then
            update calendar_blocks set lead_min = (op ->> 'lead_min')::int, call_lead_min = (op ->> 'call_lead_min')::int
             where id = (op ->> 'id')::uuid and user_id = v_uid;
          when 'goal' then
            update schedule_rules set lead_min = (op ->> 'lead_min')::int, call_lead_min = (op ->> 'call_lead_min')::int
             where goal_id = (op ->> 'id')::uuid and user_id = v_uid;
          else
            update commitments set lead_min = (op ->> 'lead_min')::int, call_lead_min = (op ->> 'call_lead_min')::int
             where id = (op ->> 'id')::uuid and user_id = v_uid;
        end case;
      when 'restore_profile' then
        v_profile := jsonb_populate_record(null::profiles, op -> 'row');
        update profiles
           set default_lead_min = v_profile.default_lead_min, default_call_min = v_profile.default_call_min,
               call_for = v_profile.call_for, daily_call_at = v_profile.daily_call_at
         where user_id = v_uid;
      else
        null;
    end case;
  end loop;

  update assistant_runs set undone_at = now() where id = p_run;
  return jsonb_build_object('undone', true);
end $$;

-- ───────────────────────── export
create or replace function export_my_data() returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'exported_at', now(),
    'profile', (select to_jsonb(p) from profiles p where p.user_id = current_uid()),
    'goals', (select coalesce(jsonb_agg(to_jsonb(g) order by g.created_at), '[]') from goals g where g.user_id = current_uid()),
    'milestones', (select coalesce(jsonb_agg(to_jsonb(m) order by m.goal_id, m.position), '[]') from milestones m where m.user_id = current_uid()),
    'schedule_rules', (select coalesce(jsonb_agg(to_jsonb(r)), '[]') from schedule_rules r where r.user_id = current_uid()),
    'commitments', (select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at), '[]') from commitments c where c.user_id = current_uid()),
    'reminders', (select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at), '[]') from reminders r where r.user_id = current_uid()),
    'calendar_blocks', (select coalesce(jsonb_agg(to_jsonb(b) order by lower(b.period)), '[]') from calendar_blocks b where b.user_id = current_uid()),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('platform', d.platform, 'updated_at', d.updated_at)), '[]') from devices d where d.user_id = current_uid()),
    'phone_status', (select to_jsonb(s) from phone_status s where s.user_id = current_uid()),
    'assistant_runs', (select coalesce(jsonb_agg(to_jsonb(a) - 'undo_payload' order by a.created_at), '[]') from assistant_runs a where a.user_id = current_uid())
  )
$$;

-- ───────────────────────── SECURITY DEFINER functions
-- Delete account: removes every row of the caller and their sign-in (its sessions cascade).
-- Runs as the owner because Supabase Auth's tables are not granted to signed-in users.
create or replace function delete_my_account() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_uid text := require_user();
begin
  delete from assistant_runs    where user_id = v_uid;
  delete from phone_alarms      where user_id = v_uid;
  delete from phone_status      where user_id = v_uid;
  delete from devices           where user_id = v_uid;
  delete from reminders         where user_id = v_uid;
  delete from calendar_blocks   where user_id = v_uid;
  delete from commitments       where user_id = v_uid;
  delete from goals             where user_id = v_uid;   -- milestones and rules cascade
  delete from profiles          where user_id = v_uid;
  if to_regclass('auth.users') is not null then
    execute 'delete from auth.users where id::text = $1' using v_uid;
  end if;
  return jsonb_build_object('deleted', true);
end $$;

-- Cron (hourly): mark missed sessions for everyone, and close sessions left running for hours.
create or replace function worker_mark_missed() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n_missed int; n_closed int;
begin
  update calendar_blocks
     set status = 'missed'
   where kind = 'session' and status in ('planned', 'snoozed')
     and upper(period) + interval '30 minutes' < now();
  get diagnostics n_missed = row_count;

  update calendar_blocks
     set status = 'done',
         finished_at = upper(period),
         minutes_done = coalesce(minutes_done, greatest(0, least(1440,
           (extract(epoch from (upper(period) - greatest(coalesce(started_at, lower(period)), lower(period)))) / 60)::int)))
   where kind = 'session' and status = 'in_progress'
     and upper(period) + interval '6 hours' < now();
  get diagnostics n_closed = row_count;

  return jsonb_build_object('missed', n_missed, 'closed', n_closed);
end $$;

-- Cron (nightly): keep every user's 14-day horizon filled, and drop what is long over.
create or replace function worker_extend_horizon() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare p record; n int := 0; c int := 0; k int;
begin
  for p in select user_id from profiles loop
    select count(*) into k from generate_blocks_for(p.user_id, 14);
    n := n + 1;
    c := c + k;
  end loop;
  delete from phone_alarms where at < now() - interval '2 days';
  delete from reminders where on_date < current_date - 30;
  return jsonb_build_object('users', n, 'conflicts', c);
end $$;

-- Cron (every minute): is any phone's alarm due that wasn't nudged yet? One cheap index
-- look-up inside the database; the dispatcher Edge Function is only called when it is true.
create or replace function worker_alarms_due() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from phone_alarms a
     where a.sent_at is null and a.at <= now() and a.at > now() - interval '10 minutes'
       and exists (select 1 from devices d where d.user_id = a.user_id))
$$;

-- The dispatcher takes the due alarms once each, with the phones to nudge.
create or replace function worker_claim_alarms()
returns table (user_id text, alarm_id text, kind text, at timestamptz, tokens text[])
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  return query
  with due as (
    update phone_alarms a set sent_at = now()
     where a.sent_at is null and a.at <= now() and a.at > now() - interval '10 minutes'
    returning a.user_id, a.alarm_id, a.kind, a.at
  )
  select d.user_id, d.alarm_id, d.kind, d.at,
         (select array_agg(v.fcm_token) from devices v where v.user_id = d.user_id)
    from due d
   where exists (select 1 from devices v where v.user_id = d.user_id);
end $$;

-- Tokens Firebase says are gone (the app was removed from that phone).
create or replace function worker_drop_tokens(p_tokens text[]) returns int
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare n int;
begin
  delete from devices where fcm_token = any (coalesce(p_tokens, '{}'));
  get diagnostics n = row_count;
  return n;
end $$;

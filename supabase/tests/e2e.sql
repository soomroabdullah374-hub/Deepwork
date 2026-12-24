-- End-to-end check of the deployed API. Run it in the Supabase SQL editor (or any SQL
-- client on this project): it uses the `http` extension, so the requests go over the
-- internet exactly like the app's.
--
-- It signs up a throwaway user with a random password, exercises the main routes with
-- that user's access token, then deletes the account. Tokens and passwords never leave
-- the function; the result only says what each step returned.

create or replace function pg_temp.j(p text) returns jsonb
language plpgsql immutable as $$
begin
  return p::jsonb;
exception when others then
  return null;
end $$;

create or replace function pg_temp.call(p_method text, p_url text, p_jwt text, p_body jsonb default null)
returns extensions.http_response
language sql as $$
  select extensions.http((
    p_method, p_url,
    array[extensions.http_header('Authorization', 'Bearer ' || p_jwt),
          extensions.http_header('x-timezone', 'Asia/Karachi')],
    case when p_body is null then null else 'application/json' end,
    case when p_body is null then null else p_body::text end
  )::extensions.http_request)
$$;

create or replace function pg_temp.e2e()
returns table (step text, status int, ok boolean, info text)
language plpgsql as $$
declare
  v_api    text := 'https://kqlrbkgiedrkhzthbqxk.supabase.co/functions/v1/api';
  v_email  text := 'e2e-' || encode(extensions.gen_random_bytes(5), 'hex') || '@example.com';
  v_pw     text := encode(extensions.gen_random_bytes(18), 'hex');
  v_today  date := (now() at time zone 'Asia/Karachi')::date;
  v_cookie text;
  v_jwt    text;
  r        extensions.http_response;
  b        jsonb;
  v_goal   text;
  v_goal2  text;
  v_block  text;
  v_slot   jsonb;
  v_uid    text;
  v_item   text;
  v_runs   int;
  v_gone   int;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '60000');

  -- ── the server's clock runs our four jobs and none that is gone (db/cron.sql says why it might not)
  select count(*) filter (where j.jobname = 'deepwork-alarms' and d.status = 'succeeded'), count(*) filter (where j.jobid is null)
    into v_runs, v_gone
    from cron.job_run_details d left join cron.job j on j.jobid = d.jobid
   where d.start_time > now() - interval '3 minutes';
  step := 'the clock'; status := null;
  ok := v_runs >= 2 and v_gone = 0 and (select count(*) from cron.job where active and jobname in
          ('deepwork-alarms', 'deepwork-missed', 'deepwork-horizon', 'deepwork-cron-log')) = 4;
  info := format('%s looks at the alarms in 3 minutes, %s runs of jobs that are gone', v_runs, v_gone); return next;

  -- ── auth, through the API exactly as the app signs in
  r := extensions.http(('POST', v_api || '/auth/sign-up', array[]::extensions.http_header[], 'application/json',
         jsonb_build_object('email', v_email, 'password', v_pw, 'name', 'E2E Tester')::text)::extensions.http_request);
  b := pg_temp.j(r.content);
  v_cookie := b ->> 'session';
  v_jwt := b ->> 'jwt';
  v_uid := b -> 'user' ->> 'id';
  step := 'auth sign-up'; status := r.status; ok := r.status = 201 and v_cookie is not null and v_jwt is not null;
  info := coalesce(b -> 'user' ->> 'email', left(r.content, 160)); return next;
  if v_jwt is null then return; end if;

  r := extensions.http(('POST', v_api || '/auth/token', array[]::extensions.http_header[], 'application/json',
         jsonb_build_object('session', v_cookie)::text)::extensions.http_request);
  step := 'auth refresh'; status := r.status; ok := r.status = 200 and pg_temp.j(r.content) ->> 'jwt' is not null;
  info := case when ok then 'fresh JWT issued' else left(r.content, 160) end; return next;

  r := pg_temp.call('GET', v_api || '/state', 'not-a-token');
  step := 'reject bad token'; status := r.status; ok := r.status = 401; info := pg_temp.j(r.content) -> 'error' ->> 'code'; return next;

  -- ── first load
  r := pg_temp.call('GET', v_api || '/state', v_jwt);
  b := pg_temp.j(r.content);
  step := 'state (first load)'; status := r.status;
  ok := r.status = 200 and b -> 'profile' ->> 'timezone' = 'Asia/Karachi' and b -> 'reminders' = '[]'::jsonb
        and b -> 'profile' ->> 'default_lead_min' = '30' and b -> 'profile' ->> 'default_call_min' = '15'
        and b -> 'profile' ->> 'call_mode' = 'always';
  info := case when r.status = 200
               then format('tz=%s name=%s goals=%s', b -> 'profile' ->> 'timezone', b -> 'profile' ->> 'display_name',
                           jsonb_array_length(b -> 'goals'))
               else left(r.content, 200) end; return next;

  -- ── commitments and clash checks
  r := pg_temp.call('POST', v_api || '/commitments', v_jwt,
         '{"title":"Training class","weekdays":[1,2,3,4],"start_time":"14:00","duration_min":180}');
  step := 'add commitment'; status := r.status; ok := r.status = 201; info := left(r.content, 120); return next;

  r := pg_temp.call('POST', v_api || '/commitments/check', v_jwt,
         '{"title":"Gym","weekdays":[2],"start_time":"15:00","duration_min":60}');
  b := pg_temp.j(r.content);
  step := 'clash check finds the class'; status := r.status;
  ok := r.status = 200 and (b ->> 'ok')::boolean is false and b -> 'clashes' -> 0 -> 'with' ->> 'title' = 'Training class';
  info := b -> 'clashes' -> 0 ->> 'message'; return next;

  r := pg_temp.call('POST', v_api || '/commitments', v_jwt,
         '{"title":"Gym","weekdays":[2],"start_time":"15:00","duration_min":60}');
  step := 'overlapping commitment refused'; status := r.status;
  ok := r.status = 409 and pg_temp.j(r.content) -> 'error' ->> 'code' = 'clash';
  info := pg_temp.j(r.content) -> 'error' ->> 'message'; return next;

  -- ── new goal flow: like the app, without the time of day, which is picked after the steps
  r := pg_temp.call('POST', v_api || '/goals/draft-plan', v_jwt, jsonb_build_object(
         'title', 'Finish AI Agent portfolio project', 'deadline', (v_today + 50)::text,
         'rule', jsonb_build_object('weekdays', jsonb_build_array(1, 3, 6), 'duration_min', 90)));
  b := pg_temp.j(r.content);
  step := 'draft milestones'; status := r.status; ok := r.status = 200 and jsonb_array_length(b -> 'milestones') >= 2;
  info := format('source=%s milestones=%s sessions=%s hours=%s', b ->> 'source', jsonb_array_length(b -> 'milestones'),
                 b -> 'capacity' ->> 'sessions', b -> 'capacity' ->> 'hours'); return next;

  r := pg_temp.call('POST', v_api || '/goals', v_jwt, jsonb_build_object(
         'title', 'Finish AI Agent portfolio project', 'why', 'Ship one agent end to end',
         'deadline', (v_today + 50)::text, 'milestones', b -> 'milestones',
         'rule', jsonb_build_object('weekdays', jsonb_build_array(1, 3, 6), 'start_time', '20:00',
                                    'duration_min', 90, 'lead_min', 10)));
  b := pg_temp.j(r.content);
  v_goal := b ->> 'goal_id';
  step := 'create goal'; status := r.status; ok := r.status = 201 and v_goal is not null;
  info := format('conflicts=%s', jsonb_array_length(b -> 'conflicts')); return next;

  r := pg_temp.call('GET', v_api || '/state', v_jwt);
  b := pg_temp.j(r.content);
  select x ->> 'id' into v_block from jsonb_array_elements(b -> 'blocks') x
   where x ->> 'kind' = 'session' and x ->> 'status' = 'planned' and (x ->> 'starts_at')::timestamptz > now() + interval '1 hour'
   order by (x ->> 'starts_at')::timestamptz limit 1;
  step := 'state with goal'; status := r.status;
  ok := r.status = 200 and jsonb_array_length(b -> 'goals') = 1 and v_block is not null;
  info := format('sessions=%s commitment blocks=%s milestones=%s',
                 (select count(*) from jsonb_array_elements(b -> 'blocks') x where x ->> 'kind' = 'session'),
                 (select count(*) from jsonb_array_elements(b -> 'blocks') x where x ->> 'kind' = 'commitment'),
                 jsonb_array_length(b -> 'goals' -> 0 -> 'milestones')); return next;

  -- ── session actions
  r := pg_temp.call('GET', v_api || '/blocks/' || v_block || '/free-slots', v_jwt);
  b := pg_temp.j(r.content);
  select s into v_slot from jsonb_array_elements(b -> 'slots') s where s -> 'taken' is null limit 1;
  step := 'free slots to move to'; status := r.status; ok := r.status = 200 and v_slot is not null;
  info := (select string_agg(format('%s (%s)', to_char((s ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi', 'Dy HH24:MI'), s ->> 'reason'), ', ')
             from jsonb_array_elements(b -> 'slots') s); return next;

  r := pg_temp.call('POST', v_api || '/blocks/' || v_block || '/move', v_jwt,
         jsonb_build_object('starts_at', v_slot ->> 'starts_at'));
  step := 'move session'; status := r.status; ok := r.status = 200 and pg_temp.j(r.content) ->> 'starts_at' is not null;
  info := pg_temp.j(r.content) ->> 'status'; return next;

  r := pg_temp.call('POST', v_api || '/blocks/' || v_block || '/start', v_jwt, '{}');
  step := 'start session'; status := r.status; ok := pg_temp.j(r.content) ->> 'status' = 'in_progress';
  info := pg_temp.j(r.content) ->> 'status'; return next;

  r := pg_temp.call('POST', v_api || '/blocks/' || v_block || '/finish', v_jwt, '{"minutes":25}');
  step := 'finish session'; status := r.status;
  ok := pg_temp.j(r.content) ->> 'status' = 'done' and (pg_temp.j(r.content) ->> 'minutes_done')::int = 25;
  info := format('%s, %s min', pg_temp.j(r.content) ->> 'status', pg_temp.j(r.content) ->> 'minutes_done'); return next;

  r := pg_temp.call('POST', v_api || '/commitments/check', v_jwt,
         jsonb_build_object('title', 'check', 'weekdays', jsonb_build_array(1, 3, 6), 'start_time', '20:00',
                            'duration_min', 90, 'ignore_goal', v_goal));
  step := 'rhythm check ignores its own sessions'; status := r.status;
  ok := r.status = 200 and (pg_temp.j(r.content) ->> 'ok')::boolean;
  info := left(r.content, 120); return next;

  r := pg_temp.call('PUT', v_api || '/goals/' || v_goal || '/rule', v_jwt,
         '{"weekdays":[1,2,4],"start_time":"15:00","duration_min":60,"lead_min":15}');
  b := pg_temp.j(r.content);
  step := 'rhythm onto class time reports clashes'; status := r.status;
  ok := r.status = 200 and jsonb_array_length(b -> 'conflicts') > 0;
  info := format('conflicts=%s first=%s', jsonb_array_length(b -> 'conflicts'), b -> 'conflicts' -> 0 ->> 'clash_title'); return next;

  r := pg_temp.call('PUT', v_api || '/goals/' || v_goal || '/rule', v_jwt,
         '{"weekdays":[1,3,6],"start_time":"20:00","duration_min":90,"lead_min":10}');
  step := 'rhythm back to evenings'; status := r.status;
  ok := r.status = 200 and jsonb_array_length(pg_temp.j(r.content) -> 'conflicts') = 0;
  info := left(r.content, 80); return next;

  r := pg_temp.call('GET', v_api || '/goals/' || v_goal || '/free-slots?minutes=45', v_jwt);
  b := pg_temp.j(r.content);
  select s into v_slot from jsonb_array_elements(b -> 'slots') s where s -> 'taken' is null limit 1;
  step := 'free times for one more session'; status := r.status; ok := r.status = 200 and v_slot is not null and (b ->> 'minutes')::int = 45;
  info := (select string_agg(format('%s (%s)', to_char((s ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi', 'Dy HH24:MI'), s ->> 'reason'), ', ')
             from jsonb_array_elements(b -> 'slots') s); return next;

  r := pg_temp.call('POST', v_api || '/goals/' || v_goal || '/sessions', v_jwt, jsonb_build_object('starts_at', v_slot ->> 'starts_at', 'minutes', 45));
  b := pg_temp.j(r.content);
  step := 'add that session'; status := r.status;
  ok := r.status = 201 and (select count(*) from jsonb_array_elements(pg_temp.j((pg_temp.call('GET', v_api || '/state', v_jwt)).content) -> 'blocks') x
    where x ->> 'goal_id' = v_goal and (x ->> 'starts_at')::timestamptz = (v_slot ->> 'starts_at')::timestamptz) = 1;
  info := left(r.content, 120); return next;

  -- ── a goal that starts later, and freer lengths
  r := pg_temp.call('POST', v_api || '/goals/draft-plan', v_jwt, jsonb_build_object(
         'title', 'Read twelve books', 'start_date', (v_today + 9)::text, 'deadline', (v_today + 30)::text,
         'rule', jsonb_build_object('weekdays', jsonb_build_array(0, 1, 2, 3, 4, 5, 6), 'duration_min', 30)));
  b := pg_temp.j(r.content);
  step := 'draft counts from the start date'; status := r.status;
  ok := r.status = 200 and (b -> 'capacity' ->> 'sessions')::int = 22;
  info := format('sessions=%s', b -> 'capacity' ->> 'sessions'); return next;

  r := pg_temp.call('POST', v_api || '/goals', v_jwt, jsonb_build_object(
         'title', 'Read twelve books', 'start_date', (v_today + 9)::text, 'deadline', (v_today + 30)::text,
         'rule', jsonb_build_object('weekdays', jsonb_build_array(0, 1, 2, 3, 4, 5, 6), 'start_time', '06:00', 'duration_min', 30)));
  v_goal2 := pg_temp.j(r.content) ->> 'goal_id';
  r := pg_temp.call('GET', v_api || '/blocks?goal=' || v_goal2, v_jwt);
  b := pg_temp.j(r.content);
  step := 'goal starts on its start date'; status := r.status;
  info := (select min(((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi')::date)::text from jsonb_array_elements(b) x);
  ok := r.status = 200 and info = (v_today + 9)::text; return next;

  r := pg_temp.call('PATCH', v_api || '/goals/' || v_goal2, v_jwt, jsonb_build_object('start_date', (v_today + 3)::text));
  r := pg_temp.call('GET', v_api || '/blocks?goal=' || v_goal2, v_jwt);
  b := pg_temp.j(r.content);
  step := 'earlier start re-books'; status := r.status;
  info := (select min(((x ->> 'starts_at')::timestamptz at time zone 'Asia/Karachi')::date)::text from jsonb_array_elements(b) x);
  ok := r.status = 200 and info = (v_today + 3)::text; return next;

  r := pg_temp.call('PATCH', v_api || '/goals/' || v_goal2, v_jwt, jsonb_build_object('start_date', (v_today + 31)::text));
  step := 'start after the deadline refused'; status := r.status;
  ok := r.status = 400 and pg_temp.j(r.content) -> 'error' ->> 'message' = 'The start date must be on or before the deadline.';
  info := pg_temp.j(r.content) -> 'error' ->> 'message'; return next;

  r := pg_temp.call('POST', v_api || '/commitments', v_jwt, jsonb_build_object(
         'title', 'Wedding', 'weekdays', '[]'::jsonb, 'one_off_date', (v_today + 45)::text,
         'start_time', '09:00', 'duration_min', 720));
  step := '12-hour one-off 45 days out'; status := r.status; ok := r.status = 201; info := left(r.content, 80);
  if ok then
    r := pg_temp.call('GET', v_api || '/blocks?from=' || to_char(now() + interval '44 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                      || '&to=' || to_char(now() + interval '47 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), v_jwt);
    ok := exists (select 1 from jsonb_array_elements(pg_temp.j(r.content)) x where x ->> 'title' = 'Wedding');
    info := case when ok then 'booked now, 45 days ahead' else left(r.content, 120) end;
  end if;
  return next;

  r := pg_temp.call('POST', v_api || '/commitments', v_jwt,
         '{"title":"Pill","weekdays":[0],"start_time":"06:45","duration_min":5}');
  step := '5-minute commitment'; status := r.status; ok := r.status = 201; info := left(r.content, 80); return next;

  r := pg_temp.call('PUT', v_api || '/goals/' || v_goal2 || '/rule', v_jwt,
         '{"weekdays":[0,1,2,3,4,5,6],"start_time":"06:00","duration_min":481,"lead_min":10}');
  step := 'session over 8 hours refused'; status := r.status;
  ok := r.status = 400; info := pg_temp.j(r.content) -> 'error' ->> 'message'; return next;

  r := pg_temp.call('PATCH', v_api || '/profile', v_jwt, '{"quiet_start":"22:30","speak_replies":false}');
  step := 'settings'; status := r.status; ok := r.status = 200 and pg_temp.j(r.content) ->> 'quiet_start' = '22:30:00';
  info := pg_temp.j(r.content) ->> 'quiet_start'; return next;

  -- ── deep work now, with a rating; the times things ring
  r := pg_temp.call('POST', v_api || '/focus/start', v_jwt, jsonb_build_object('minutes', 25, 'title', 'Write the report'));
  b := pg_temp.j(r.content);
  v_item := b ->> 'id';
  step := 'deep work now'; status := r.status;
  ok := (r.status = 201 and b ->> 'status' = 'in_progress') or (r.status = 409 and b -> 'error' ->> 'code' = 'clash');
  info := coalesce(b ->> 'title', b -> 'error' ->> 'message'); return next;

  if v_item is not null then
    r := pg_temp.call('POST', v_api || '/blocks/' || v_item || '/extend', v_jwt, '{"minutes":5}');
    step := 'five more minutes'; status := r.status;
    ok := r.status = 200 or (r.status = 409 and pg_temp.j(r.content) -> 'error' ->> 'code' = 'clash');
    info := left(coalesce(pg_temp.j(r.content) ->> 'ends_at', r.content), 100); return next;

    r := pg_temp.call('POST', v_api || '/blocks/' || v_item || '/finish', v_jwt, '{"minutes":20,"rating":4,"note":"Went well"}');
    b := pg_temp.j(r.content);
    step := 'finish with a rating and a note'; status := r.status;
    ok := b ->> 'status' = 'done' and (b ->> 'rating')::int = 4 and b ->> 'note' = 'Went well';
    info := format('%s, rating %s', b ->> 'status', b ->> 'rating'); return next;
  end if;

  r := pg_temp.call('GET', v_api || '/state', v_jwt);
  select x ->> 'id' into v_item from jsonb_array_elements(pg_temp.j(r.content) -> 'blocks') x
   where x ->> 'status' = 'planned' and (x ->> 'starts_at')::timestamptz > now() + interval '1 day' limit 1;
  r := pg_temp.call('POST', v_api || '/blocks/' || v_item || '/alerts', v_jwt, '{"lead_min":45,"call_lead_min":5}');
  b := pg_temp.j(r.content);
  step := 'one item rings at its own times'; status := r.status;
  ok := r.status = 200 and (b ->> 'lead_min')::int = 45 and (b ->> 'call_lead_min')::int = 5;
  info := format('remind %s, call %s', b ->> 'lead_min', b ->> 'call_lead_min'); return next;

  r := pg_temp.call('GET', v_api || '/insights?days=28', v_jwt);
  b := pg_temp.j(r.content);
  step := 'insights'; status := r.status; ok := r.status = 200 and (b -> 'sessions' ->> 'done')::int >= 1;
  info := left((b -> 'sessions')::text, 140); return next;

  -- ── "call me at 5", the phone's alarms and its own report
  r := pg_temp.call('POST', v_api || '/reminders', v_jwt, jsonb_build_object(
         'title', 'Read me my day', 'about', 'schedule', 'mode', 'call', 'at_time', '17:00', 'weekdays', jsonb_build_array(0,1,2,3,4,5,6)));
  v_item := coalesce(pg_temp.j(r.content) ->> 'reminder_id', pg_temp.j(r.content) ->> 'id');
  step := 'call me at five every day'; status := r.status; ok := r.status = 201 and v_item is not null;
  info := left(r.content, 100); return next;

  r := pg_temp.call('PATCH', v_api || '/reminders/' || v_item, v_jwt, jsonb_build_object(
         'title', 'Call Ali', 'mode', 'notify', 'at_time', '18:30', 'on_date', (v_today + 1)::text));
  step := 'change the reminder'; status := r.status; ok := r.status = 200; info := left(r.content, 100); return next;

  r := pg_temp.call('GET', v_api || '/state', v_jwt);
  b := pg_temp.j(r.content) -> 'reminders' -> 0;
  step := 'the state has it'; status := r.status;
  ok := b ->> 'title' = 'Call Ali' and b ->> 'mode' = 'notify' and b ->> 'on_date' = (v_today + 1)::text;
  info := left(b::text, 140); return next;

  r := pg_temp.call('DELETE', v_api || '/reminders/' || v_item, v_jwt);
  step := 'delete the reminder'; status := r.status; ok := r.status = 200; info := left(r.content, 80); return next;

  r := pg_temp.call('POST', v_api || '/reminders', v_jwt, jsonb_build_object('title', 'Take medicine', 'mode', 'call', 'at_time', '21:00', 'on_date', (v_today + 1)::text));
  v_item := coalesce(pg_temp.j(r.content) ->> 'reminder_id', pg_temp.j(r.content) ->> 'id');
  b := pg_temp.j((pg_temp.call('GET', v_api || '/state', v_jwt)).content) -> 'reminders' -> 0;
  step := 'a reminder rings at the usual times'; status := r.status;
  ok := r.status = 201 and b ->> 'mode' = 'call' and b -> 'lead_min' = 'null'::jsonb and b -> 'call_lead_min' = 'null'::jsonb;
  info := left(b::text, 200); return next;

  r := pg_temp.call('PATCH', v_api || '/reminders/' || v_item, v_jwt, jsonb_build_object('title', 'Take medicine', 'mode', 'call', 'at_time', '21:00',
         'on_date', (v_today + 1)::text, 'lead_min', 60, 'call_lead_min', 0));
  b := pg_temp.j((pg_temp.call('GET', v_api || '/state', v_jwt)).content) -> 'reminders' -> 0;
  step := 'or at times of its own'; status := r.status;
  ok := r.status = 200 and b ->> 'lead_min' = '60' and b ->> 'call_lead_min' = '0'; info := left(b::text, 200); return next;

  r := pg_temp.call('PUT', v_api || '/alarms', v_jwt, jsonb_build_object('alarms', jsonb_build_array(
         jsonb_build_object('id', 'call:e2e:1', 'kind', 'call', 'at', to_char(now() + interval '2 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
         jsonb_build_object('id', 'lead:e2e:1', 'kind', 'notify', 'at', to_char(now() + interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))));
  step := 'the phone sends its alarms'; status := r.status; ok := r.status = 200 and (pg_temp.j(r.content) ->> 'alarms')::int = 2;
  info := left(r.content, 80); return next;

  r := pg_temp.call('PUT', v_api || '/phone', v_jwt,
         '{"app_version":"2.0.0","model":"e2e","os_version":"11","checks":{"notifications":true},"log":[{"id":"x","at":1,"what":"rang"}]}');
  step := 'the phone reports its settings and rings'; status := r.status; ok := r.status = 200; info := left(r.content, 80); return next;

  r := pg_temp.call('POST', v_api || '/devices', v_jwt, jsonb_build_object('token', 'e2e-' || encode(extensions.gen_random_bytes(20), 'hex'), 'platform', 'android'));
  step := 'the phone keeps its own reminders'; status := r.status; ok := r.status = 200 and (pg_temp.j(r.content) ->> 'push')::boolean is false;
  info := left(r.content, 100); return next;

  -- ── assistant (answers 503 until the AI keys are in the Edge Function secrets)
  r := pg_temp.call('POST', v_api || '/assistant/plan', v_jwt, '{"text":"Add gym tomorrow at 7 pm"}');
  b := pg_temp.j(r.content);
  step := 'assistant plan'; status := r.status;
  ok := r.status = 200 or (r.status = 503 and b -> 'error' ->> 'code' = 'ai_not_configured');
  info := coalesce(b ->> 'reply_text', b -> 'error' ->> 'message'); return next;

  r := pg_temp.call('POST', v_api || '/assistant/plan', v_jwt, '{"text":"Call me and tell me my schedule."}');
  b := pg_temp.j(r.content);
  step := '"call me and tell me my schedule" rings now'; status := r.status;
  ok := r.status = 200 and b -> 'actions' -> 0 ->> 'type' = 'call_now' and b -> 'actions' -> 0 ->> 'status' = 'info';
  info := coalesce(b ->> 'reply_text', left(r.content, 160)); return next;

  -- ── export, then delete everything
  r := pg_temp.call('GET', v_api || '/export', v_jwt);
  b := pg_temp.j(r.content);
  step := 'export'; status := r.status; ok := r.status = 200 and b ? 'calendar_blocks';
  info := format('goals=%s blocks=%s', jsonb_array_length(b -> 'goals'), jsonb_array_length(b -> 'calendar_blocks')); return next;

  r := pg_temp.call('DELETE', v_api || '/account', v_jwt);
  step := 'delete account'; status := r.status; ok := r.status = 200 and (pg_temp.j(r.content) ->> 'deleted')::boolean;
  info := left(r.content, 80); return next;

  step := 'nothing is left behind'; status := null;
  ok := not exists (select 1 from auth.users where id::text = v_uid) and not exists (select 1 from public.profiles where user_id = v_uid);
  info := null; return next;
end $$;

select * from pg_temp.e2e();

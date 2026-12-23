-- DeepWork — tests for reminders, focus items, call times, session actions, the assistant's
-- newer actions, insights and what the phone reports. Run as the API role after api_test.sql.

\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '{"sub":"test-user-features"}', false);

create or replace function pg_temp.run(p_checks jsonb) returns uuid language sql as $$
  insert into assistant_runs (transcript, plan, checks) values ('test', '{}', p_checks) returning id
$$;

do $$
declare
  s jsonb; r jsonb; g uuid; c uuid; b jsonb; n int; e text; d text; t timestamptz; v_run uuid; v_id uuid;
  v_today date; v_block calendar_blocks;
begin
  -- F1: the defaults the user asked for: a notification 30 minutes before, a call 15 before, every time
  s := app_state(now() - interval '7 days', now() + interval '14 days', 'Tester', 'Asia/Karachi');
  v_today := (now() at time zone 'Asia/Karachi')::date;
  assert (s -> 'profile' ->> 'default_lead_min')::int = 30 and (s -> 'profile' ->> 'default_call_min')::int = 15 and s -> 'profile' ->> 'call_mode' = 'always'
     and s -> 'profile' ->> 'call_for' = 'all', format('FAIL F1: %s', s -> 'profile');
  assert s -> 'profile' ->> 'daily_call_at' = '08:00:00', 'FAIL F1: no daily schedule call';
  assert jsonb_array_length(s -> 'reminders') = 0, 'FAIL F1: reminders missing from the state';
  r := update_profile('{"default_lead_min":20,"default_call_min":5,"call_for":"focus","call_mode":"missed","daily_call_at":"06:30","evening_at":null,"weekly_target_min":600}');
  assert (r ->> 'default_lead_min')::int = 20 and r ->> 'call_for' = 'focus' and r ->> 'call_mode' = 'missed'
     and r ->> 'daily_call_at' = '06:30:00' and r ->> 'evening_at' is null and (r ->> 'weekly_target_min')::int = 600, format('FAIL F1: %s', r);
  begin
    perform update_profile('{"call_for":"everyone"}');
    raise exception 'FAIL F1: a wrong setting was saved';
  exception when check_violation then null;
  end;
  raise notice 'PASS F1: reminder, call and daily-call defaults, and they can be changed';

  -- F2: deep work without a goal is a session of its own; its call times can be its own too
  r := save_commitment(jsonb_build_object('title', 'Deep work', 'focus', true, 'note', 'Chapter 3', 'weekdays', '[1,2,3,4,5]'::jsonb,
         'start_time', '21:00', 'duration_min', 90, 'lead_min', 45, 'call_lead_min', 15));
  c := (r ->> 'commitment_id')::uuid;
  select count(*) into n from calendar_blocks where commitment_id = c and kind = 'session';
  assert n >= 9, format('FAIL F2: expected weekday sessions, got %s', n);
  s := app_state(now() - interval '1 day', now() + interval '14 days');
  assert (select (x ->> 'focus')::boolean and (x ->> 'lead_min')::int = 45 and (x ->> 'call_lead_min')::int = 15 and x ->> 'note' = 'Chapter 3'
            from jsonb_array_elements(s -> 'commitments') x), format('FAIL F2: %s', s -> 'commitments');
  -- turning focus off makes them plain commitments again, and back
  r := save_commitment(jsonb_build_object('id', c, 'title', 'Deep work', 'focus', false, 'weekdays', '[1,2,3,4,5]'::jsonb, 'start_time', '21:00', 'duration_min', 90));
  select count(*) into n from calendar_blocks where commitment_id = c and kind = 'session';
  assert n = 0, 'FAIL F2: still sessions after focus was turned off';
  r := save_commitment(jsonb_build_object('id', c, 'title', 'Deep work', 'focus', true, 'lead_min', null, 'weekdays', '[1,2,3,4,5]'::jsonb, 'start_time', '21:00', 'duration_min', 90));
  assert (select lead_min is null and call_lead_min = 15 from commitments where id = c), 'FAIL F2: back to the default reminder time';
  raise notice 'PASS F2: focus commitments are sessions, with their own reminder and call times';

  -- F3: an edit that keeps the time leaves hand-moved occurrences alone; a new time books again
  select x.* into v_block from calendar_blocks x where commitment_id = c and lower(period) > now() + interval '1 day' order by lower(period) limit 1;
  r := block_action(v_block.id, 'move', jsonb_build_object('starts_at', lower(v_block.period) - interval '3 hours'));
  r := save_commitment(jsonb_build_object('id', c, 'title', 'Deep focus', 'weekdays', '[1,2,3,4,5]'::jsonb, 'start_time', '21:00', 'duration_min', 90));
  assert (select lower(period) = lower(v_block.period) - interval '3 hours' and title = 'Deep focus' from calendar_blocks where id = v_block.id),
    'FAIL F3: a title change moved an occurrence back';
  r := save_commitment(jsonb_build_object('id', c, 'title', 'Deep focus', 'weekdays', '[1,2,3,4,5]'::jsonb, 'start_time', '20:00', 'duration_min', 90));
  assert (select bool_and((lower(period) at time zone 'Asia/Karachi')::time = '20:00') from calendar_blocks
           where commitment_id = c and status = 'planned' and lower(period) > now()), 'FAIL F3: a new time did not rebook';
  raise notice 'PASS F3: edits keep hand-moved occurrences unless the time itself changes';

  -- F4: reminders take no calendar time, and must be in the future
  r := save_reminder(jsonb_build_object('title', 'Call the doctor', 'mode', 'call', 'at_time', '20:15', 'on_date', (v_today + 1)::text));
  v_id := (r ->> 'id')::uuid;
  assert r ->> 'mode' = 'call' and r ->> 'about' = 'note' and (r ->> 'enabled')::boolean, format('FAIL F4: %s', r);
  -- without times of its own it follows the usual ones; a call at 0 is at its time
  assert r ? 'lead_min' and r ->> 'lead_min' is null and r ->> 'call_lead_min' is null, format('FAIL F4: %s', r);
  r := save_reminder(jsonb_build_object('id', v_id, 'title', 'Call the doctor', 'at_time', '20:15', 'on_date', (v_today + 1)::text, 'lead_min', 45, 'call_lead_min', 0));
  assert (r ->> 'lead_min')::int = 45 and (r ->> 'call_lead_min')::int = 0, format('FAIL F4: %s', r);
  r := save_reminder(jsonb_build_object('id', v_id, 'title', 'Call the doctor', 'at_time', '20:15', 'on_date', (v_today + 1)::text, 'lead_min', null));
  assert r ->> 'lead_min' is null and (r ->> 'call_lead_min')::int = 0, format('FAIL F4: %s', r);
  begin
    perform save_reminder(jsonb_build_object('title', 'Too early', 'at_time', '20:15', 'on_date', (v_today + 1)::text, 'call_lead_min', 241));
    raise exception 'FAIL F4: a call five hours before was saved';
  exception when check_violation then null;
  end;
  r := save_reminder('{"title":"My day","about":"schedule","mode":"call","at_time":"07:00","weekdays":[1,2,3,4,5,6,0]}');
  begin
    perform save_reminder(jsonb_build_object('title', 'Too late', 'at_time', '00:00', 'on_date', (v_today)::text));
    raise exception 'FAIL F4: a reminder in the past was saved';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform save_reminder('{"title":"No day","at_time":"07:00"}');
    raise exception 'FAIL F4: a reminder without a day was saved';
  exception when check_violation then null;
  end;
  s := app_state(now() - interval '1 day', now() + interval '14 days');
  assert jsonb_array_length(s -> 'reminders') = 2 and (s -> 'reminders' -> 0 ->> 'title') = 'My day', format('FAIL F4: %s', s -> 'reminders');
  r := save_reminder(jsonb_build_object('id', v_id, 'title', 'Call the doctor', 'mode', 'notify', 'at_time', '20:30', 'on_date', (v_today + 1)::text, 'enabled', false));
  assert r ->> 'mode' = 'notify' and not (r ->> 'enabled')::boolean and r ->> 'at_time' = '20:30:00', format('FAIL F4: %s', r);
  assert delete_reminder(v_id) ->> 'deleted' = v_id::text, 'FAIL F4: delete';
  assert delete_reminder(v_id) is null, 'FAIL F4: deleted twice';
  raise notice 'PASS F4: reminders by call or notification, once or weekly, edited and deleted';

  -- F5: "deep work now" runs at once, and says what is in the way when something is
  delete from calendar_blocks where user_id = current_uid() and period && tstzrange(now(), now() + interval '3 hours');
  r := start_focus('{"minutes":45}');
  assert r ->> 'status' = 'in_progress' and r ->> 'kind' = 'session' and r ->> 'title' = 'Deep work'
     and (r ->> 'ends_at')::timestamptz - (r ->> 'starts_at')::timestamptz = interval '45 minutes', format('FAIL F5: %s', r);
  b := r;
  begin
    perform start_focus('{"minutes":30,"title":"Another"}');
    raise exception 'FAIL F5: two sessions at once';
  exception when exclusion_violation then
    get stacked diagnostics d = pg_exception_detail;
    assert d::jsonb ->> 'title' = 'Deep work', format('FAIL F5: %s', d);
  end;
  select count(*) into n from commitments where title = 'Another';
  assert n = 0, 'FAIL F5: a refused session left something behind';
  raise notice 'PASS F5: a session can start right now, and never on top of another';

  -- F6: finishing early gives the time back, and keeps rating, note and planned length
  update calendar_blocks set period = tstzrange(now() - interval '20 minutes', now() + interval '25 minutes', '[)'),
         started_at = now() - interval '20 minutes' where id = (b ->> 'id')::uuid;
  r := block_action((b ->> 'id')::uuid, 'finish', '{"rating":4,"note":" Good start "}');
  assert r ->> 'status' = 'done' and (r ->> 'minutes_done')::int = 20 and (r ->> 'planned_min')::int = 45 and (r ->> 'rating')::int = 4
     and r ->> 'note' = 'Good start' and (r ->> 'ends_at')::timestamptz = now(), format('FAIL F6: %s', r);
  raise notice 'PASS F6: finish counts the minutes worked, frees the rest, keeps rating and note';
  -- (out of the way of the next checks, which need the time around now)
  update calendar_blocks set period = tstzrange(now() - interval '1 day 20 minutes', now() - interval '1 day', '[)'),
         slot_start = slot_start - interval '1 day', started_at = started_at - interval '1 day' where id = (b ->> 'id')::uuid;

  -- finished in its first minute (started by mistake): it must not hold the hour
  b := start_focus('{"minutes":60,"title":"Oops"}');
  r := block_action((b ->> 'id')::uuid, 'finish');
  assert r ->> 'status' = 'done' and (r ->> 'ends_at')::timestamptz <= now() + interval '1 second', format('FAIL F6: kept the hour %s', r);
  delete from commitments where title = 'Oops' and user_id = current_uid();
  delete from calendar_blocks where id = (b ->> 'id')::uuid;
  raise notice 'PASS F6: a session finished right away gives its whole time back';

  -- F7: a session started early or late moves to when it was started
  r := create_goal(jsonb_build_object('title', 'Learn Kotlin', 'deadline', (v_today + 40)::text,
         'rule', '{"weekdays":[0,1,2,3,4,5,6],"start_time":"11:00","duration_min":60}'::jsonb));
  g := (r ->> 'goal_id')::uuid;
  assert (select lead_min is null and call_lead_min is null from schedule_rules where goal_id = g), 'FAIL F7: a goal should follow the default times';
  insert into calendar_blocks (kind, goal_id, title, period) values ('session', g, 'Learn Kotlin', tstzrange(now() + interval '30 minutes', now() + interval '90 minutes', '[)'))
    returning id into v_id;
  r := block_action(v_id, 'start');
  assert (r ->> 'starts_at')::timestamptz = now() and (r ->> 'ends_at')::timestamptz = now() + interval '60 minutes', format('FAIL F7: early start %s', r);
  -- extend it, and refuse when the next thing is in the way
  r := block_action(v_id, 'extend', '{"minutes":15}');
  assert (r ->> 'ends_at')::timestamptz = now() + interval '75 minutes' and (r ->> 'planned_min')::int = 60, format('FAIL F7: extend %s', r);
  insert into calendar_blocks (kind, commitment_id, title, period) values ('commitment', (select id from commitments where user_id = current_uid() limit 1), 'Dinner',
         tstzrange(now() + interval '80 minutes', now() + interval '140 minutes', '[)'));
  begin
    perform block_action(v_id, 'extend', '{"minutes":30}');
    raise exception 'FAIL F7: extended into dinner';
  exception when exclusion_violation then
    get stacked diagnostics d = pg_exception_detail;
    assert d::jsonb ->> 'title' = 'Dinner', format('FAIL F7: %s', d);
  end;
  -- late, with dinner next: starts now and still ends as planned
  update calendar_blocks set status = 'planned', started_at = null, planned_min = null,
         period = tstzrange(now() - interval '10 minutes', now() + interval '80 minutes', '[)') where id = v_id;
  r := block_action(v_id, 'start');
  assert (r ->> 'starts_at')::timestamptz = now() and (r ->> 'ends_at')::timestamptz = now() + interval '80 minutes' and (r ->> 'planned_min')::int = 90,
    format('FAIL F7: late start %s', r);
  begin
    perform block_action((select id from calendar_blocks where title = 'Dinner' and user_id = current_uid()), 'start');
    raise exception 'FAIL F7: dinner was started as a session';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS F7: early and late starts move the session, extending stops at the next thing';

  -- F8: snoozing into the next thing keeps the planned end; with no room left it says what is there
  update calendar_blocks set status = 'planned', started_at = null, planned_min = null,
         period = tstzrange(now() + interval '20 minutes', now() + interval '80 minutes', '[)') where id = v_id;
  r := block_action(v_id, 'snooze', '{"minutes":10}');
  assert r ->> 'status' = 'snoozed' and (r ->> 'starts_at')::timestamptz = now() + interval '30 minutes'
     and (r ->> 'ends_at')::timestamptz = now() + interval '80 minutes' and (r ->> 'planned_min')::int = 60, format('FAIL F8: %s', r);
  begin
    perform block_action(v_id, 'snooze', '{"minutes":45}');
    raise exception 'FAIL F8: snoozed to nothing';
  exception when exclusion_violation then null;
  end;
  r := block_action(v_id, 'alerts', '{"lead_min":0,"call_lead_min":25}');
  assert (r ->> 'lead_min')::int = 0 and (r ->> 'call_lead_min')::int = 25, format('FAIL F8: %s', r);
  r := block_action(v_id, 'alerts', '{"lead_min":null}');
  assert r ->> 'lead_min' is null and (r ->> 'call_lead_min')::int = 25, format('FAIL F8: %s', r);
  r := block_action(v_id, 'skip', '{"reason":"Too tired"}');
  r := block_action(v_id, 'restore');
  assert r ->> 'status' = 'planned' and r ->> 'started_at' is null, format('FAIL F8: %s', r);
  raise notice 'PASS F8: snooze shortens instead of clashing, one session can have its own call time';

  -- F8b: a change made on the phone without internet arrives later, with the time it was made,
  -- and counts once even when the phone sends it twice
  update calendar_blocks set status = 'planned', started_at = null, planned_min = null, action_key = null,
         period = tstzrange(now() - interval '3 hours', now() - interval '2 hours', '[)') where id = v_id;
  r := block_action(v_id, 'start', jsonb_build_object('at', now() - interval '175 minutes', 'key', 'p1'));
  assert (r ->> 'starts_at')::timestamptz = now() - interval '175 minutes' and (r ->> 'started_at')::timestamptz = now() - interval '175 minutes'
     and (r ->> 'ends_at')::timestamptz = now() - interval '115 minutes', format('FAIL F8b: start %s', r);
  r := block_action(v_id, 'finish', jsonb_build_object('at', now() - interval '135 minutes', 'key', 'p2'));
  assert (r ->> 'minutes_done')::int = 40 and (r ->> 'finished_at')::timestamptz = now() - interval '135 minutes'
     and (r ->> 'ends_at')::timestamptz = now() - interval '135 minutes', format('FAIL F8b: finish %s', r);
  update calendar_blocks set status = 'planned', started_at = null, finished_at = null, minutes_done = null, planned_min = null,
         period = tstzrange(now() + interval '10 minutes', now() + interval '40 minutes', '[)') where id = v_id;
  r := block_action(v_id, 'snooze', '{"minutes":5,"key":"p3"}');
  r := block_action(v_id, 'snooze', '{"minutes":5,"key":"p3"}');
  assert (r ->> 'starts_at')::timestamptz = now() + interval '15 minutes', format('FAIL F8b: snoozed twice %s', r);
  r := block_action(v_id, 'snooze', '{"minutes":5,"key":"p4"}');
  assert (r ->> 'starts_at')::timestamptz = now() + interval '20 minutes', format('FAIL F8b: %s', r);
  -- a phone whose clock is wrong can't write into the future or the distant past
  r := block_action(v_id, 'skip', jsonb_build_object('at', now() + interval '5 days'));
  r := block_action(v_id, 'restore');
  r := block_action(v_id, 'finish', jsonb_build_object('at', now() + interval '5 days', 'key', 'p5'));
  assert (r ->> 'finished_at')::timestamptz = now(), format('FAIL F8b: finished in the future %s', r);
  r := block_action(v_id, 'finish', jsonb_build_object('at', now() - interval '90 days', 'key', 'p6'));
  assert (r ->> 'finished_at')::timestamptz = now() - interval '3 days', format('FAIL F8b: finished months ago %s', r);
  update calendar_blocks set status = 'planned', started_at = null, finished_at = null, minutes_done = null, planned_min = null,
         period = tstzrange(now() + interval '20 minutes', now() + interval '80 minutes', '[)') where id = v_id;
  raise notice 'PASS F8b: changes made offline keep their real time and count once';

  -- F9: the assistant's newer actions, each applied and undone
  v_run := pg_temp.run(jsonb_build_array(
    jsonb_build_object('index', 0, 'type', 'add_commitment', 'status', 'ok', 'title', 'Night study', 'focus', true, 'local_date', (v_today + 2)::text,
                       'local_start_time', '03:00', 'duration_min', 45, 'repeat_weekdays', '[]'::jsonb, 'lead_min', 5, 'call_lead_min', 2),
    jsonb_build_object('index', 1, 'type', 'add_reminder', 'status', 'ok', 'title', 'Dawa', 'mode', 'call', 'about', 'note', 'local_date', (v_today + 1)::text,
                       'local_start_time', '17:00', 'repeat_weekdays', '[]'::jsonb, 'lead_min', 0, 'call_lead_min', 0),
    jsonb_build_object('index', 2, 'type', 'daily_call', 'status', 'ok', 'local_start_time', '07:15'),
    jsonb_build_object('index', 3, 'type', 'set_alerts', 'status', 'ok', 'call_lead_min', 20),
    jsonb_build_object('index', 4, 'type', 'set_alerts', 'status', 'ok', 'goal_id', g, 'lead_min', 60),
    jsonb_build_object('index', 5, 'type', 'add_goal', 'status', 'ok', 'title', 'IELTS band 7', 'deadline', (v_today + 60)::text,
                       'rule', '{"weekdays":[6],"start_time":"04:00","duration_min":60}'::jsonb),
    jsonb_build_object('index', 6, 'type', 'show_schedule', 'status', 'ok'),
    jsonb_build_object('index', 7, 'type', 'move_session', 'status', 'ok', 'session_id', (select id from calendar_blocks where title = 'Dinner' and user_id = current_uid()),
                       'starts_at', now() + interval '100 minutes', 'ends_at', now() + interval '160 minutes')));
  r := assistant_apply(v_run, array[0, 1, 2, 3, 4, 5, 6, 7]);
  assert jsonb_array_length(r -> 'applied') = 7, format('FAIL F9: %s', r);
  assert (select kind = 'session' from calendar_blocks where title = 'Night study'), 'FAIL F9: the study session is not a session';
  assert (select lead_min = 5 and call_lead_min = 2 and created_by = 'assistant' from commitments where title = 'Night study'), 'FAIL F9: its own times';
  assert exists (select 1 from reminders where title = 'Dawa' and at_time = '17:00' and on_date = v_today + 1 and lead_min = 0 and call_lead_min = 0), 'FAIL F9: no reminder';
  assert (select daily_call_at = '07:15' and default_call_min = 20 and default_lead_min = 20 from profiles), 'FAIL F9: profile times';
  assert (select lead_min = 60 and call_lead_min is null from schedule_rules where goal_id = g), 'FAIL F9: goal times';
  assert exists (select 1 from goals where title = 'IELTS band 7' and created_by = 'assistant'), 'FAIL F9: no goal';
  assert (select lower(period) = now() + interval '100 minutes' from calendar_blocks where title = 'Dinner'), 'FAIL F9: a commitment occurrence was not moved';
  perform assistant_undo(v_run);
  assert not exists (select 1 from commitments where title = 'Night study') and not exists (select 1 from reminders where title = 'Dawa')
     and not exists (select 1 from goals where title = 'IELTS band 7'), 'FAIL F9: undo left things behind';
  assert (select daily_call_at = '06:30' and default_call_min = 5 from profiles), 'FAIL F9: undo did not restore the profile';
  assert (select lead_min is null from schedule_rules where goal_id = g), 'FAIL F9: undo did not restore the goal times';
  assert (select lower(period) = now() + interval '80 minutes' from calendar_blocks where title = 'Dinner'), 'FAIL F9: undo did not move dinner back';
  raise notice 'PASS F9: assistant can add focus work, reminders, goals and call times, and undo them';

  -- F10: deleting a reminder through the assistant, and undo brings it back
  select id into v_id from reminders where title = 'My day';
  update reminders set lead_min = 10 where id = v_id;
  v_run := pg_temp.run(jsonb_build_array(jsonb_build_object('index', 0, 'type', 'delete_reminder', 'status', 'ok', 'reminder_id', v_id),
                                         jsonb_build_object('index', 1, 'type', 'daily_call', 'status', 'ok')));
  perform assistant_apply(v_run, array[0, 1]);
  assert not exists (select 1 from reminders where id = v_id) and (select daily_call_at is null from profiles), 'FAIL F10: not removed';
  perform assistant_undo(v_run);
  assert exists (select 1 from reminders where id = v_id and about = 'schedule' and lead_min = 10) and (select daily_call_at = '06:30' from profiles), 'FAIL F10: not back';
  raise notice 'PASS F10: a reminder and the daily call can be stopped, and undone';

  -- F11: insights count what happened, in local time
  insert into calendar_blocks (kind, goal_id, title, period, status, minutes_done, planned_min, rating, started_at, slot_start) values
    ('session', g, 'Learn Kotlin', tstzrange(now() - interval '5 days', now() - interval '5 days' + interval '1 hour', '[)'), 'done', 55, 60, 5, now() - interval '5 days' + interval '6 minutes', now() - interval '5 days'),
    ('session', g, 'Learn Kotlin', tstzrange(now() - interval '4 days', now() - interval '4 days' + interval '1 hour', '[)'), 'done', 60, 60, 3, now() - interval '4 days', now() - interval '4 days');
  insert into calendar_blocks (kind, goal_id, title, period, status, note) values
    ('session', g, 'Learn Kotlin', tstzrange(now() - interval '3 days', now() - interval '3 days' + interval '1 hour', '[)'), 'skipped', 'Too tired'),
    ('session', g, 'Learn Kotlin', tstzrange(now() - interval '2 days', now() - interval '2 days' + interval '1 hour', '[)'), 'missed', null);
  r := my_insights(28);
  assert (r -> 'sessions' ->> 'done')::int = 3 and (r -> 'sessions' ->> 'missed')::int = 1 and (r -> 'sessions' ->> 'skipped')::int = 1
     and (r -> 'sessions' ->> 'minutes')::int = 135, format('FAIL F11: %s', r -> 'sessions');
  assert (r ->> 'longest_streak')::int = 2, format('FAIL F11: longest streak %s', r ->> 'longest_streak');
  assert r -> 'reasons' -> 0 ->> 'reason' = 'Too tired' and jsonb_array_length(r -> 'by_goal') = 2, format('FAIL F11: %s', r);
  assert (r -> 'sessions' ->> 'avg_rating')::numeric = 4.0, format('FAIL F11: rating %s', r -> 'sessions');
  assert (select sum((x ->> 'minutes')::int) from jsonb_array_elements(r -> 'by_day') x) = 135, 'FAIL F11: by day';
  raise notice 'PASS F11: insights by day, hour, goal and reason, with rating, lateness and longest streak';

  -- F11b: the days are whole local days: today and the ones before it, not "so many hours ago"
  r := my_insights(7);
  insert into calendar_blocks (kind, goal_id, title, period, status, minutes_done, planned_min)
  select 'session', g, 'Learn Kotlin', tstzrange(at, at + interval '30 minutes', '[)'), 'done', 30, 30
    from (values ((date_trunc('day', now() at time zone my_tz()) - interval '6 days') at time zone my_tz()),            -- the first minute that counts
                 ((date_trunc('day', now() at time zone my_tz()) - interval '6 days 30 minutes') at time zone my_tz())) t(at); -- the evening before
  assert (my_insights(7) -> 'sessions' ->> 'done')::int = (r -> 'sessions' ->> 'done')::int + 1, format('FAIL F11b: %s, before %s', my_insights(7) -> 'sessions', r -> 'sessions');
  delete from calendar_blocks where title = 'Learn Kotlin' and minutes_done = 30;
  raise notice 'PASS F11b: insights count whole local days';

  -- F12: the phone's alarm list and its own report
  r := sync_alarms(jsonb_build_array(jsonb_build_object('id', 'a1', 'kind', 'call', 'at', now() + interval '1 hour'),
                                     jsonb_build_object('id', 'a2', 'kind', 'notify', 'at', now() + interval '2 hours'),
                                     jsonb_build_object('id', 'gone', 'kind', 'call', 'at', now() - interval '1 hour')));
  assert (r ->> 'alarms')::int = 2, format('FAIL F12: %s', r);
  update phone_alarms set sent_at = now() where alarm_id = 'a1';
  r := sync_alarms(jsonb_build_array(jsonb_build_object('id', 'a1', 'kind', 'call', 'at', now() + interval '1 hour'),
                                     jsonb_build_object('id', 'a3', 'kind', 'call', 'at', now() + interval '3 hours')));
  assert (select string_agg(alarm_id, ',' order by alarm_id) from phone_alarms) = 'a1,a3', 'FAIL F12: the list was not replaced';
  assert (select sent_at is not null from phone_alarms where alarm_id = 'a1'), 'FAIL F12: an alarm already nudged would be nudged again';
  r := report_phone('{"app_version":"2.0.0","model":"vivo V2027","os_version":"11","checks":{"exact":true},"log":[{"id":"a1","rang":true}]}');
  r := report_phone('{"app_version":"2.0.1","model":"vivo V2027","os_version":"11","checks":{"exact":false},"log":[]}');
  assert (select app_version = '2.0.1' and checks ->> 'exact' = 'false' from phone_status), 'FAIL F12: the report was not replaced';
  r := export_my_data();
  assert jsonb_array_length(r -> 'reminders') = 1 and r -> 'phone_status' ->> 'model' = 'vivo V2027', 'FAIL F12: export';
  raise notice 'PASS F12: the alarm list is replaced without re-sending, the phone report is kept once';

  perform delete_my_account();
  assert not exists (select 1 from reminders) and not exists (select 1 from phone_status) and not exists (select 1 from phone_alarms),
    'FAIL F12: delete_my_account left rows';
end $$;

-- F14–F16: a deleted series keeps what was done, one more session for a goal, enough free times
select set_config('request.jwt.claims', '{"sub":"test-user-history"}', false);
do $$
declare
  s jsonb; r jsonb; g uuid; c uuid; o uuid; n int; d text; v_run uuid; v_today date; v_done uuid; v_next uuid;
begin
  s := app_state(now() - interval '7 days', now() + interval '14 days', 'Tester', 'Asia/Karachi');
  v_today := (now() at time zone 'Asia/Karachi')::date;

  -- F14: a weekly series with sessions already done
  r := save_commitment('{"title":"Quran","focus":true,"weekdays":[0,1,2,3,4,5,6],"start_time":"05:00","duration_min":30}');
  c := (r ->> 'commitment_id')::uuid;
  insert into calendar_blocks (kind, commitment_id, title, period, slot_start, status, minutes_done, planned_min)
  values ('session', c, 'Quran', tstzrange(now() - interval '50 hours', now() - interval '49 hours', '[)'), now() - interval '50 hours', 'done', 30, 30)
  returning id into v_done;
  insert into calendar_blocks (kind, commitment_id, title, period, slot_start, status)
  values ('session', c, 'Quran', tstzrange(now() - interval '26 hours', now() - interval '25 hours', '[)'), now() - interval '26 hours', 'missed');
  select id into v_next from calendar_blocks where commitment_id = c and lower(period) > now() order by lower(period) limit 1;
  assert v_next is not null, 'FAIL F14: nothing booked';

  -- through the assistant, and back
  v_run := pg_temp.run(jsonb_build_array(jsonb_build_object('index', 0, 'type', 'delete_commitment', 'status', 'ok', 'scope', 'series', 'commitment_id', c)));
  select count(*) into n from calendar_blocks where commitment_id = c;
  perform assistant_apply(v_run, array[0]);
  assert not exists (select 1 from calendar_blocks where commitment_id = c and lower(period) > now()), 'FAIL F14: the coming ones stayed';
  assert exists (select 1 from calendar_blocks where id = v_done), 'FAIL F14: the assistant deleted what was done';
  perform assistant_undo(v_run);
  assert (select count(*) from calendar_blocks where commitment_id = c) = n and exists (select 1 from calendar_blocks where id = v_next), 'FAIL F14: undo did not bring the series back';
  s := app_state(now() - interval '7 days', now() + interval '14 days');
  assert jsonb_array_length(s -> 'commitments') = 1, 'FAIL F14: undo left it hidden';

  -- by hand
  assert delete_commitment(c) ->> 'deleted' = c::text, 'FAIL F14: delete';
  s := app_state(now() - interval '7 days', now() + interval '14 days');
  assert jsonb_array_length(s -> 'commitments') = 0, 'FAIL F14: a deleted series is still listed';
  assert (select count(*) from jsonb_array_elements(s -> 'blocks') b where (b ->> 'starts_at')::timestamptz > now()) = 0,
    'FAIL F14: a deleted series was booked again';
  assert (select count(*) from jsonb_array_elements(s -> 'blocks') b where b ->> 'title' = 'Quran') = 2, 'FAIL F14: its history is gone';
  assert (my_insights(28) -> 'sessions' ->> 'done')::int = 1, 'FAIL F14: insights forgot the work';
  assert delete_commitment(c) is null, 'FAIL F14: deleted twice';
  begin
    perform save_commitment(jsonb_build_object('id', c, 'title', 'Back again', 'weekdays', '[1]'::jsonb, 'start_time', '05:00', 'duration_min', 30));
    raise exception 'FAIL F14: a deleted series could be edited';
  exception when no_data_found then null;
  end;
  -- its time is free for something else
  r := save_commitment('{"title":"Gym","weekdays":[0,1,2,3,4,5,6],"start_time":"05:00","duration_min":30}');
  o := (r ->> 'commitment_id')::uuid;
  -- nothing done in this one: it goes completely
  assert delete_commitment(o) ->> 'deleted' = o::text, 'FAIL F14: delete an unused series';
  assert not exists (select 1 from commitments where id = o), 'FAIL F14: an unused series was kept';
  -- something planned once is deleted with everything, also after it was done
  r := start_focus('{"minutes":25,"title":"Wrong one"}');
  o := (r ->> 'commitment_id')::uuid;
  perform block_action((r ->> 'id')::uuid, 'finish', '{"minutes":25}');
  assert delete_commitment(o) ->> 'deleted' = o::text, 'FAIL F14: delete a one-off';
  assert not exists (select 1 from calendar_blocks where commitment_id = o), 'FAIL F14: a one-off was kept';
  raise notice 'PASS F14: deleting a series keeps what was done, frees the rest, and can be undone';

  -- F15: one more session for a goal, outside its rhythm
  r := create_goal(jsonb_build_object('title', 'Portfolio', 'deadline', (v_today + 40)::text, 'milestones', '[]'::jsonb,
         'rule', '{"weekdays":[1],"start_time":"03:00","duration_min":75}'::jsonb));
  g := (r ->> 'goal_id')::uuid;
  r := add_session(jsonb_build_object('goal_id', g, 'starts_at', now() + interval '30 hours'));
  assert r ->> 'title' = 'Portfolio' and r ->> 'kind' = 'session' and (r ->> 'goal_id')::uuid = g
     and (r ->> 'ends_at')::timestamptz - (r ->> 'starts_at')::timestamptz = interval '75 minutes', format('FAIL F15: %s', r);
  begin
    perform add_session(jsonb_build_object('goal_id', g, 'starts_at', now() + interval '31 hours', 'minutes', 30));
    raise exception 'FAIL F15: two sessions at one time';
  exception when exclusion_violation then
    get stacked diagnostics d = pg_exception_detail;
    assert d::jsonb ->> 'title' = 'Portfolio', format('FAIL F15: detail %s', d);
  end;
  begin
    perform add_session(jsonb_build_object('goal_id', g, 'starts_at', now() - interval '3 hours', 'minutes', 30));
    raise exception 'FAIL F15: a session in the past';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform add_session(jsonb_build_object('goal_id', gen_random_uuid(), 'starts_at', now() + interval '50 hours'));
    raise exception 'FAIL F15: a session for nobody''s goal';
  exception when no_data_found then null;
  end;
  raise notice 'PASS F15: one more session for a goal, checked like the rest';

  -- F16: a call offers "tomorrow, same time", which is far down the list of free quarter hours
  select count(*) into n from free_slots(30, now(), now() + interval '48 hours', 150, null, 15);
  assert n > 60, format('FAIL F16: only %s free times', n);
  raise notice 'PASS F16: free times reach through tomorrow';

  -- F17: "my class is at 2 from now on": the assistant changes a weekly commitment, and back
  delete from calendar_blocks where goal_id = g; -- 30 hours from now may be the middle of the night
  r := save_commitment('{"title":"Early class","note":"Room 4","weekdays":[0,1,2,3,4,5,6],"start_time":"01:00","duration_min":30,"lead_min":45}');
  c := (r ->> 'commitment_id')::uuid;
  select id into v_next from calendar_blocks where commitment_id = c and lower(period) > now() order by lower(period) offset 2 limit 1;
  update calendar_blocks set period = tstzrange(lower(period) + interval '90 minutes', upper(period) + interval '90 minutes', '[)') where id = v_next;
  select string_agg(id::text || lower(period), ',' order by lower(period)) into d from calendar_blocks where commitment_id = c;
  v_run := pg_temp.run(jsonb_build_array(jsonb_build_object('index', 0, 'type', 'update_rule', 'status', 'ok', 'commitment_id', c,
                                                            'rule', '{"weekdays":[1,3],"start_time":"02:00","duration_min":60}'::jsonb)));
  r := assistant_apply(v_run, array[0]);
  assert r -> 'applied' -> 0 ->> 'id' = c::text, format('FAIL F17: %s', r);
  assert (select title = 'Early class' and note = 'Room 4' and lead_min = 45 and weekdays = '{1,3}' and start_time = '02:00' and duration_min = 60
            from commitments where id = c), 'FAIL F17: the commitment';
  assert (select count(*) >= 3 and bool_and((lower(period) at time zone 'Asia/Karachi')::time = '02:00'
                                            and extract(dow from lower(period) at time zone 'Asia/Karachi') in (1, 3)
                                            and upper(period) - lower(period) = interval '1 hour')
            from calendar_blocks where commitment_id = c and lower(period) > now()), 'FAIL F17: its coming days';
  perform assistant_undo(v_run);
  assert (select weekdays = '{0,1,2,3,4,5,6}' and start_time = '01:00' and duration_min = 30 from commitments where id = c), 'FAIL F17: undo the commitment';
  assert d = (select string_agg(id::text || lower(period), ',' order by lower(period)) from calendar_blocks where commitment_id = c), 'FAIL F17: undo its days';
  -- a clash changes nothing
  perform save_commitment('{"title":"Sehri","weekdays":[3],"start_time":"02:30","duration_min":20}');
  v_run := pg_temp.run(jsonb_build_array(jsonb_build_object('index', 0, 'type', 'update_rule', 'status', 'ok', 'commitment_id', c, 'rule', '{"start_time":"02:15"}'::jsonb)));
  begin
    perform assistant_apply(v_run, array[0]);
    raise exception 'FAIL F17: it was booked over something else';
  exception when exclusion_violation then null;
  end;
  assert (select start_time = '01:00' from commitments where id = c), 'FAIL F17: half a change stayed';
  raise notice 'PASS F17: the assistant gives a weekly commitment new days or another time, and takes it back';

  -- one-offs of long ago are no longer sent to the phone; their sessions stay in the calendar
  insert into commitments (title, focus, start_time, duration_min, one_off_date) values ('Long ago', true, '10:00', 30, v_today - 60);
  s := app_state(now() - interval '7 days', now() + interval '14 days');
  assert not exists (select 1 from jsonb_array_elements(s -> 'commitments') x where x ->> 'title' = 'Long ago'), 'FAIL F16: old one-offs pile up';
  perform delete_my_account();
end $$;

-- F13: without signing in there is nothing, and the workers are out of reach
do $$
begin
  begin
    perform worker_mark_missed();
    raise exception 'FAIL F13: a signed-in user ran a worker';
  exception when insufficient_privilege then null;
  end;
  assert not has_function_privilege('anon', 'app_state(timestamptz,timestamptz,text,text)', 'execute'), 'FAIL F13: anon can call app_state';
  assert not has_function_privilege('anon', 'delete_my_account()', 'execute'), 'FAIL F13: anon can call delete_my_account';
  assert not exists (select 1 from pg_class k where k.relnamespace = 'public'::regnamespace and k.relkind = 'r'
                      and has_table_privilege('anon', k.oid, 'select, insert, update, delete')), 'FAIL F13: anon can reach a table';
  assert not exists (select 1 from pg_class k where k.relnamespace = 'public'::regnamespace and k.relkind = 'r'
                      and not (k.relrowsecurity and k.relforcerowsecurity)), 'FAIL F13: a table without row-level security';
  raise notice 'PASS F13: nothing is open to people who are not signed in';
end $$;
select set_config('request.jwt.claims', '', false);

-- Fixtures for worker_test.sql, written as a normal signed-in user would.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '{"sub":"test-user-worker"}', false);
insert into profiles (display_name, timezone) values ('Worker test', 'UTC');
insert into goals (id, title, deadline)
  values ('d0000000-0000-0000-0000-000000000001', 'Worker goal', current_date + 30);
insert into schedule_rules (goal_id, weekdays, start_time, duration_min)
  values ('d0000000-0000-0000-0000-000000000001', '{0,1,2,3,4,5,6}', '00:00', 60);
-- a session that ended two hours ago and never started  → missed
insert into calendar_blocks (kind, goal_id, title, period)
  values ('session', 'd0000000-0000-0000-0000-000000000001', 'Worker goal',
          tstzrange(now() - interval '3 hours', now() - interval '2 hours', '[)'));
-- a session left running 7 hours past its end → closed as done
insert into calendar_blocks (kind, goal_id, title, period, status, started_at)
  values ('session', 'd0000000-0000-0000-0000-000000000001', 'Worker goal',
          tstzrange(now() - interval '9 hours', now() - interval '8 hours', '[)'), 'in_progress', now() - interval '9 hours');
insert into devices (fcm_token, platform) values ('token-worker-test-good-000', 'android'), ('token-worker-test-bad-0000', 'android');
-- the phone's alarms: one due now, one due long ago (too late to help), one still to come
insert into phone_alarms (alarm_id, kind, at) values
  ('due-call', 'call', now() - interval '20 seconds'),
  ('old-note', 'notify', now() - interval '40 minutes'),
  ('later-call', 'call', now() + interval '1 hour');
-- someone without a phone registered: nothing to send to
select set_config('request.jwt.claims', '{"sub":"test-user-no-phone"}', false);
insert into phone_alarms (alarm_id, kind, at) values ('due-nowhere', 'call', now() - interval '20 seconds');

-- DeepWork — tests for the functions the server runs for everyone (cron, dispatcher).
-- worker_fixtures.sql runs first as a user; these checks run as service_role.

\set ON_ERROR_STOP on

do $$
declare r jsonb;
begin
  r := worker_mark_missed();
  assert (r ->> 'missed')::int >= 1, format('FAIL W1: expected a missed session, got %s', r);
  assert (r ->> 'closed')::int >= 1, format('FAIL W1: expected a stale running session to close, got %s', r);
  raise notice 'PASS W1: worker_mark_missed %', r;
end $$;

do $$
declare r jsonb;
begin
  r := worker_extend_horizon();
  assert (r ->> 'users')::int >= 1, format('FAIL W2: %s', r);
  raise notice 'PASS W2: worker_extend_horizon %', r;
end $$;

do $$
declare n int; v record;
begin
  assert worker_alarms_due(), 'FAIL W3: a due alarm was not seen';
  select count(*) into n from worker_claim_alarms();
  assert n = 1, format('FAIL W3: expected the one due alarm with a phone, got %s', n);
  assert not worker_alarms_due(), 'FAIL W3: still due after it was taken';
  select count(*) into n from worker_claim_alarms();
  assert n = 0, 'FAIL W3: the same alarm was taken twice';
  raise notice 'PASS W3: a due phone alarm is taken once; old, future and phoneless ones are left';
end $$;

do $$
declare n int;
begin
  n := worker_drop_tokens(array['token-worker-test-bad-0000']);
  assert n = 1, 'FAIL W4: the dead token was not removed';
  raise notice 'PASS W4: tokens Firebase no longer knows are removed';
end $$;

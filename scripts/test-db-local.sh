#!/usr/bin/env bash
# Rebuild a local test database from db/*.sql and run every db/tests suite the way Supabase
# runs them: users as `authenticated` (row-level security applies), the workers as
# `service_role`.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/pg-local.sh
P="psql -h /tmp -p 55432 -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "drop database if exists deepwork_test"
for r in deepwork_api deepwork_worker; do $P -c "drop role if exists $r"; done
for r in anon authenticated service_role dispatcher; do
  if [ "$($P -tAc "select 1 from pg_roles where rolname = '$r'")" = "1" ]; then
    $P -c "drop owned by $r" -c "drop role $r"
  fi
done
$P -c "create database deepwork_test"
# Supabase hands every new table and function to anon and authenticated: the grants have to
# hold against that, so the test database does the same
$P -d deepwork_test -c "create role anon nologin" -c "create role authenticated nologin" -c "create role service_role nologin bypassrls" \
  -c "alter default privileges in schema public grant all on tables to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on functions to anon, authenticated, service_role" \
  -c "alter default privileges in schema public grant all on sequences to anon, authenticated, service_role"
for f in schema functions api grants; do $P -d deepwork_test -f db/$f.sql; done
# the files are re-run on a live database when a function changes: once more must be harmless
for f in functions api grants; do $P -d deepwork_test -f db/$f.sql; done
$P -d deepwork_test -c "create role deepwork_api login password 'test' in role authenticated" \
                    -c "create role deepwork_worker login password 'test' in role service_role"
fail=0
run() {
  psql -h /tmp -p 55432 -U "$1" -d deepwork_test -v ON_ERROR_STOP=1 -q -f "$2" 2>&1 | { grep -E "NOTICE|ERROR|FAIL|CONTEXT|DETAIL" || true; } | sed -E 's/^psql:[^:]+:[0-9]+: //' | tee /tmp/deepwork-db-test.out
  if grep -qE "ERROR|FAIL" /tmp/deepwork-db-test.out; then fail=1; fi
}
run deepwork_api db/tests/db_test.sql
run deepwork_api db/tests/api_test.sql
run deepwork_api db/tests/features_test.sql
psql -h /tmp -p 55432 -U deepwork_api -d deepwork_test -v ON_ERROR_STOP=1 -q -f db/tests/worker_fixtures.sql >/dev/null
run deepwork_worker db/tests/worker_test.sql
[ $fail = 0 ] && echo "ALL DATABASE TESTS PASSED" || { echo "DATABASE TESTS FAILED"; exit 1; }

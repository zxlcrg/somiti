#!/bin/bash
# Proves the latest backup can be restored, without touching the live data:
# restores it into a scratch database, checks it, compares it with the live
# database, then drops the scratch copy. Runs by itself every Sunday from 05:00;
# also run it by hand after any change to the backup setup.
#   restore-test.sh [--from local|offsite]
set -Eeuo pipefail
FROM=local
[ "${1:-}" = "--from" ] && FROM="${2:-local}"
TEST_DB=somiti_restore_test
case "$FROM" in local) REPO=/backups/local ;; offsite) REPO="${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is not set}" ;; *) echo "--from must be local or offsite" >&2; exit 2 ;; esac

alert() {
  [ -n "${ALERT_NTFY_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -H "Title: Somiti: restore test failed" -H "Priority: high" -H "Tags: rotating_light" -d "$1" "$ALERT_NTFY_URL" || true
}
fail() { echo "[restore-test] FAILED: $*" >&2; alert "Restore test (${FROM}) failed: $*"; FAILED_REPORTED=1; exit 1; }
# Always leave no scratch database behind, and alert on any unexpected error.
on_exit() {
  local rc=$?
  psql -d postgres -qc "drop database if exists $TEST_DB with (force)" > /dev/null 2>&1 || true
  if [ $rc -ne 0 ] && [ -z "${FAILED_REPORTED:-}" ]; then alert "Restore test (${FROM}) stopped with an error. Check: docker compose logs backup"; fi
}
trap on_exit EXIT
q() { psql -d "$1" -tAc "$2"; }

psql -d postgres -qc "drop database if exists $TEST_DB with (force)" > /dev/null
# Test the newest real backup (restore.sh skips pre-restore copies when it picks "latest").
restore.sh --from "$FROM" --into "$TEST_DB"

# 1. How old is the backup in the repository tested? Over 26 hours means a night was missed.
last=$(restic -r "$REPO" snapshots --host somiti --tag nightly --tag daytime --json | grep -o '"time":"[^"]*"' | cut -d'"' -f4 | sort | tail -1 || true)
[ -n "$last" ] || fail "no nightly or daytime backup found in ${FROM}"
age_h=$(( ( $(date +%s) - $(date -d "$last" +%s) ) / 3600 ))
echo "[restore-test] latest backup in ${FROM} is ${age_h} hours old"
[ "$age_h" -le 26 ] || fail "the newest ${FROM} backup is ${age_h} hours old (should be under 26)"

# 2. Same tables and migrations as the live database.
live_tables=$(q somiti "select count(*) from pg_tables where schemaname='public'")
test_tables=$(q $TEST_DB "select count(*) from pg_tables where schemaname='public'")
[ "$live_tables" = "$test_tables" ] || fail "table count differs: live $live_tables, restored $test_tables"
live_mig=$(q somiti "select count(*) from drizzle.__drizzle_migrations")
test_mig=$(q $TEST_DB "select count(*) from drizzle.__drizzle_migrations")
[ "$live_mig" = "$test_mig" ] || echo "[restore-test] note: live has $live_mig migrations, backup has $test_mig (a deploy since the backup?)"

# 3. The books balance in the restored copy, for every somiti.
unbalanced=$(q $TEST_DB "select count(*) from (select tenant_id from journal_line group by tenant_id having sum(debit) <> sum(credit)) x")
[ "$unbalanced" = 0 ] || fail "$unbalanced somiti(s) have debits <> credits in the restored copy"

# 4. Row-level security survived the restore.
no_rls="select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)"
[ "$(q $TEST_DB "$no_rls")" = "$(q somiti "$no_rls")" ] || fail "row-level security differs between live and restored copy"

# 5. Row counts, restored vs live (live may be a little ahead).
echo "[restore-test] rows (restored / live):"
for t in tenant app_user member journal_entry journal_line savings_account loan; do
  if [ "$(q $TEST_DB "select to_regclass('public.$t') is not null")" = t ]; then
    r=$(q $TEST_DB "select count(*) from $t"); l=$(q somiti "select count(*) from $t")
    printf '  %-16s %8s / %s\n' "$t" "$r" "$l"
    [ "$r" -le "$l" ] || fail "$t has more rows in the backup than live"
  fi
done
echo "[restore-test] PASSED"

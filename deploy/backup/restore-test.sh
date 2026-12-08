#!/bin/bash
# Proves the latest backup can be restored, without touching the live data:
# restores it into a scratch database, checks it, compares it with the live
# database, then drops the scratch copy. Run it monthly (see the runbook).
#   restore-test.sh [--from local|offsite]
set -euo pipefail
FROM="${2:-local}"
[ "${1:-}" = "--from" ] || FROM=local
TEST_DB=somiti_restore_test
fail() { echo "[restore-test] FAILED: $*" >&2; exit 1; }

psql -d postgres -c "drop database if exists $TEST_DB with (force)" > /dev/null
restore.sh --from "$FROM" --into "$TEST_DB"
trap 'psql -d postgres -c "drop database if exists '"$TEST_DB"' with (force)" > /dev/null' EXIT

q() { psql -d "$1" -tAc "$2"; }

# 1. How old is the backup? More than 26 hours means a night was missed.
last=$(restic -r /backups/local snapshots --host somiti --latest 1 --json 2>/dev/null | grep -o '"time":"[^"]*"' | tail -1 | cut -d'"' -f4)
age_h=$(( ( $(date +%s) - $(date -d "$last" +%s) ) / 3600 )) || age_h="?"
echo "[restore-test] latest backup is ${age_h} hours old"
if [ "$age_h" != "?" ] && [ "$age_h" -gt 26 ]; then echo "[restore-test] WARNING: no backup in the last 26 hours; check: docker compose logs backup"; fi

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

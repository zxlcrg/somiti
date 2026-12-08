#!/bin/bash
# Restores a backup into a database.
#
#   restore.sh --into somiti_restore_test               # a scratch copy, safe any time
#   restore.sh --into somiti --replace                  # replace the live database (stop the app first!)
# Options:
#   --from local|offsite   which repository (default: local; off-site if there is no local one)
#   --snapshot ID          a restic snapshot id. Default: the newest backup that is
#                          not a pre-restore copy. List them with:
#                          restic -r /backups/local snapshots
#
# The snapshot is chosen before anything else happens, so the safety copy
# taken below can never be the one restored.
#
# Replacing a database never destroys it: the backup is restored into
# <name>_incoming first, and only when that worked is the old database
# renamed to <name>_before_restore_<time> and the new one put in its place.
# If the old database holds data, a pre-restore copy of it is also saved
# (on this server only) beforehand.
set -Eeuo pipefail

FROM=local SNAPSHOT="" INTO="" REPLACE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --snapshot) SNAPSHOT="$2"; shift 2 ;;
    --into) INTO="$2"; shift 2 ;;
    --replace) REPLACE=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ -n "$INTO" ] || { echo "give --into <database>" >&2; exit 2; }
[[ "$INTO" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "bad database name: $INTO" >&2; exit 2; }
[ -z "$SNAPSHOT" ] || [[ "$SNAPSHOT" =~ ^[0-9a-f]{8,64}$ ]] || { echo "bad snapshot id: $SNAPSHOT" >&2; exit 2; }

case "$FROM" in
  local) REPO=/backups/local ;;
  offsite) REPO="${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is not set}" ;;
  *) echo "--from must be local or offsite" >&2; exit 2 ;;
esac
if [ "$FROM" = local ]; then
  rc=0; restic -r "$REPO" cat config > /dev/null 2>&1 || rc=$?
  if [ $rc -eq 10 ]; then
    echo "[restore] no backups on this server; using the off-site repository"
    REPO="${RESTIC_REPOSITORY:?no local repository and RESTIC_REPOSITORY is not set}"
  elif [ $rc -ne 0 ]; then
    echo "can't open the backups on this server (restic exit $rc); add --from offsite to use the off-site copy" >&2; exit 1
  fi
fi

# 1. Pin the snapshot now: newest of the real backups unless one was named.
if [ -z "$SNAPSHOT" ]; then
  # restic lists snapshots oldest first; the last row is the newest.
  SNAPSHOT=$(restic -r "$REPO" snapshots --host somiti --tag nightly --tag daytime --tag manual --tag pre-deploy --compact \
    | grep -E '^[0-9a-f]{8} ' | tail -1 | cut -d' ' -f1 || true)
  [ -n "$SNAPSHOT" ] || { echo "no backups found in $REPO (to use the off-site copy add: --from offsite)" >&2; exit 1; }
fi
echo "[restore] using this backup:"
restic -r "$REPO" snapshots --host somiti "$SNAPSHOT"

dbexists() { [ "$(psql -d postgres -tAc "select 1 from pg_database where datname = '$1'")" = 1 ]; }
hasdata() { [ "$(psql -d "$1" -tAc "select to_regclass('drizzle.__drizzle_migrations') is not null")" = t ]; }
INCOMING="${INTO}_incoming"
OLD="${INTO}_before_restore_$(date +%Y%m%d_%H%M)"

if dbexists "$INTO"; then
  [ "$REPLACE" = 1 ] || { echo "database $INTO already exists; add --replace to swap in the backup" >&2; exit 2; }
  busy=$(psql -d postgres -tAc "select count(*) from pg_stat_activity where datname = '$INTO' and backend_type = 'client backend'")
  [ "$busy" = 0 ] || { echo "$busy connection(s) still open to $INTO (the app?); stop it first: docker compose stop app" >&2; exit 2; }
  if [ "$INTO" = somiti ] && hasdata "$INTO"; then
    echo "[restore] saving a copy of the current database first (tag pre-restore, this server only)"
    LOCAL_ONLY=1 backup.sh pre-restore
  fi
fi

# From here on no scheduled backup may start against the database being swapped.
exec 9> /backups/.backup.lock
flock -w 1800 9 || { echo "a backup is still running after 30 minutes; try again later" >&2; exit 1; }

WORK=$(mktemp -d)
SWAPPING=0
cleanup() {
  rm -rf "$WORK"
  # Before the swap the side database is just scratch; after it, it is the live one.
  [ "$SWAPPING" = 1 ] || psql -d postgres -qc "drop database if exists \"$INCOMING\" with (force)" > /dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[restore] fetching the backup"
timeout 60m restic -r "$REPO" dump --retry-lock 10m --host somiti "$SNAPSHOT" /somiti.dump > "$WORK/somiti.dump"
pg_restore --list "$WORK/somiti.dump" > /dev/null

psql -v ON_ERROR_STOP=1 -qd postgres -c "drop database if exists \"$INCOMING\" with (force)"
psql -v ON_ERROR_STOP=1 -qd postgres -c "create database \"$INCOMING\" owner somiti_owner"
psql -v ON_ERROR_STOP=1 -qd "$INCOMING" -c "alter schema public owner to somiti_owner"
echo "[restore] restoring into ${INCOMING}"
pg_restore --exit-on-error --single-transaction --dbname="$INCOMING" "$WORK/somiti.dump"
psql -v ON_ERROR_STOP=1 -qd postgres -c "revoke all on database \"$INCOMING\" from public; grant connect on database \"$INCOMING\" to somiti_owner, somiti_app"

if dbexists "$INTO"; then
  if ! psql -v ON_ERROR_STOP=1 -qd postgres -c "alter database \"$INTO\" rename to \"$OLD\""; then
    SWAPPING=1  # keep the restored copy for a retry
    echo "[restore] could not move the current database aside (still in use?). Nothing changed; the backup is ready in ${INCOMING}." >&2
    exit 1
  fi
  SWAPPING=1
  if ! psql -v ON_ERROR_STOP=1 -qd postgres -c "alter database \"$INCOMING\" rename to \"$INTO\""; then
    psql -qd postgres -c "alter database \"$OLD\" rename to \"$INTO\"" || true
    echo "[restore] could not swap in the backup; the old database is back in place, the backup is in ${INCOMING}" >&2
    exit 1
  fi
  echo "[restore] the old database is kept as ${OLD}; drop it once all is well:"
  echo "          docker compose exec db psql -U postgres -c 'drop database ${OLD}'"
else
  SWAPPING=1
  psql -v ON_ERROR_STOP=1 -qd postgres -c "alter database \"$INCOMING\" rename to \"$INTO\""
fi
members=$(psql -d "$INTO" -tAc "select count(*) from member" 2>/dev/null || echo "?")
echo "[restore] done: ${INTO} now holds the backup above (${members} members)"

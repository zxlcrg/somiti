#!/bin/bash
# Restores a backup into a database.
#
#   restore.sh --into somiti_restore_test               # a scratch copy, safe any time
#   restore.sh --into somiti --replace                  # replace the live database (stop the app first!)
# Options:
#   --from local|offsite   which repository (default: local, falls back to off-site if empty)
#   --snapshot ID          a restic snapshot id (default: latest). List them with:
#                          restic -r /backups/local snapshots
#
# Replacing a database never destroys it: the backup is restored into
# <name>_incoming first, and only when that worked is the old database
# renamed to <name>_before_restore_<time> and the new one put in its place.
# A copy of the old one is also backed up (tag pre-restore) beforehand.
set -Eeuo pipefail

FROM=local SNAPSHOT=latest INTO="" REPLACE=0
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
[[ "$SNAPSHOT" =~ ^[a-z0-9]+$ ]] || { echo "bad snapshot id: $SNAPSHOT" >&2; exit 2; }

case "$FROM" in
  local) REPO=/backups/local ;;
  offsite) REPO="${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is not set}" ;;
  *) echo "--from must be local or offsite" >&2; exit 2 ;;
esac
if [ "$FROM" = local ] && ! restic -r "$REPO" cat config > /dev/null 2>&1; then
  echo "[restore] no backups on this server; using the off-site repository"
  REPO="${RESTIC_REPOSITORY:?no local repository and RESTIC_REPOSITORY is not set}"
fi

dbexists() { [ "$(psql -d postgres -tAc "select 1 from pg_database where datname = '$1'")" = 1 ]; }
INCOMING="${INTO}_incoming"
STAMP=$(date +%Y%m%d_%H%M)
OLD="${INTO}_before_restore_${STAMP}"

if dbexists "$INTO"; then
  [ "$REPLACE" = 1 ] || { echo "database $INTO already exists; add --replace to swap in the backup" >&2; exit 2; }
  busy=$(psql -d postgres -tAc "select count(*) from pg_stat_activity where datname = '$INTO'")
  [ "$busy" = 0 ] || { echo "$busy connection(s) still open to $INTO (the app?); stop it first: docker compose stop app" >&2; exit 2; }
  if [ "$INTO" = somiti ]; then
    echo "[restore] backing up the current database first (tag pre-restore)"
    backup.sh pre-restore
  fi
fi

WORK=$(mktemp -d)
cleanup() { rm -rf "$WORK"; psql -d postgres -qc "drop database if exists \"$INCOMING\" with (force)" > /dev/null 2>&1 || true; }
trap cleanup EXIT

echo "[restore] fetching snapshot ${SNAPSHOT} from ${REPO}"
restic -r "$REPO" snapshots --host somiti "$SNAPSHOT" --compact
restic -r "$REPO" dump --host somiti "$SNAPSHOT" /somiti.dump > "$WORK/somiti.dump"
pg_restore --list "$WORK/somiti.dump" > /dev/null

psql -v ON_ERROR_STOP=1 -qd postgres -c "drop database if exists \"$INCOMING\" with (force)"
psql -v ON_ERROR_STOP=1 -qd postgres -c "create database \"$INCOMING\" owner somiti_owner"
psql -v ON_ERROR_STOP=1 -qd "$INCOMING" -c "alter schema public owner to somiti_owner"
echo "[restore] restoring into ${INCOMING}"
pg_restore --exit-on-error --single-transaction --dbname="$INCOMING" "$WORK/somiti.dump"
psql -v ON_ERROR_STOP=1 -qd postgres -c "revoke all on database \"$INCOMING\" from public; grant connect on database \"$INCOMING\" to somiti_owner, somiti_app"

if dbexists "$INTO"; then
  psql -v ON_ERROR_STOP=1 -qd postgres -c "alter database \"$INTO\" rename to \"$OLD\""
  echo "[restore] the old database is kept as ${OLD}; drop it once all is well:"
  echo "          docker compose exec db psql -U postgres -c 'drop database ${OLD}'"
fi
psql -v ON_ERROR_STOP=1 -qd postgres -c "alter database \"$INCOMING\" rename to \"$INTO\""
echo "[restore] done: ${INTO} now holds snapshot ${SNAPSHOT}"

#!/bin/bash
# Restores a backup into a database.
#
#   restore.sh --into somiti_restore_test               # a scratch copy, safe any time
#   restore.sh --into somiti --replace                  # replace the live database (app stopped!)
# Options:
#   --from local|offsite   which repository (default: local, falls back to off-site if empty)
#   --snapshot ID          a restic snapshot id (default: latest). List them with:
#                          restic -r /backups/local snapshots
set -euo pipefail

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

case "$FROM" in
  local) REPO=/backups/local ;;
  offsite) REPO="${RESTIC_REPOSITORY:?RESTIC_REPOSITORY is not set}" ;;
  *) echo "--from must be local or offsite" >&2; exit 2 ;;
esac
if [ "$FROM" = local ] && ! restic -r "$REPO" cat config > /dev/null 2>&1; then
  echo "[restore] no backups on this server; using the off-site repository"
  REPO="${RESTIC_REPOSITORY:?no local repository and RESTIC_REPOSITORY is not set}"
fi

exists=$(psql -d postgres -tAc "select 1 from pg_database where datname = '$INTO'")
if [ "$exists" = 1 ]; then
  if [ "$REPLACE" != 1 ]; then
    echo "database $INTO already exists; add --replace to overwrite it" >&2; exit 2
  fi
  busy=$(psql -d postgres -tAc "select count(*) from pg_stat_activity where datname = '$INTO' and usename = 'somiti_app'")
  if [ "$busy" != 0 ]; then
    echo "the app is still connected to $INTO; stop it first: docker compose stop app" >&2; exit 2
  fi
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
echo "[restore] fetching snapshot ${SNAPSHOT} from ${REPO}"
restic -r "$REPO" snapshots --host somiti "$SNAPSHOT" --compact
restic -r "$REPO" dump --host somiti "$SNAPSHOT" /somiti.dump > "$WORK/somiti.dump"
pg_restore --list "$WORK/somiti.dump" > /dev/null

if [ "$exists" = 1 ]; then
  echo "[restore] dropping ${INTO}"
  psql -v ON_ERROR_STOP=1 -d postgres -c "drop database \"$INTO\" with (force)"
fi
psql -v ON_ERROR_STOP=1 -d postgres -c "create database \"$INTO\" owner somiti_owner"
psql -v ON_ERROR_STOP=1 -d "$INTO" -c "alter schema public owner to somiti_owner"
echo "[restore] restoring into ${INTO}"
pg_restore --exit-on-error --single-transaction --dbname="$INTO" "$WORK/somiti.dump"
psql -v ON_ERROR_STOP=1 -d postgres -c "revoke all on database \"$INTO\" from public; grant connect on database \"$INTO\" to somiti_owner, somiti_app"
echo "[restore] done: ${INTO} now holds snapshot ${SNAPSHOT}"

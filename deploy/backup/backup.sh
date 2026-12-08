#!/bin/bash
# One backup run:
#   1. pg_dump the somiti database (custom format) and the roles list.
#   2. Store both, encrypted by restic (RESTIC_PASSWORD), in a repository on
#      this server (/backups/local) and, if RESTIC_REPOSITORY is set, off-site.
#   3. Keep 14 daily, 8 weekly, 24 monthly and 10 yearly copies.
#   4. Ping HEALTHCHECK_PING_URL on success (or /fail on failure), so a
#      missed or broken backup sends an alert.
#
# Dumps run as the postgres superuser: row-level security would hide every
# row from any other role, and the dump would come out empty.
set -euo pipefail

LOCAL_REPO=/backups/local
STAMP=$(date +%Y-%m-%dT%H%M)
# A fixed folder, so every snapshot has the same paths.
WORK=/var/tmp/somiti-backup
rm -rf "$WORK" && mkdir -p "$WORK" && chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

ping_hc() {
  [ -n "${HEALTHCHECK_PING_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${HEALTHCHECK_PING_URL}$1" || true
}
alert() {
  [ -n "${ALERT_NTFY_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -H "Title: Somiti: backup failed" -H "Priority: high" -H "Tags: rotating_light" \
    -d "$1" "$ALERT_NTFY_URL" || true
}
on_error() {
  local msg="Backup ${STAMP} failed at line $1. Check: docker compose logs backup"
  echo "[backup] $msg" >&2
  ping_hc /fail
  alert "$msg"
}
trap 'on_error $LINENO' ERR

ping_hc /start
echo "[backup] ${STAMP}: dumping database"
pg_dump --format=custom --compress=6 --file="$WORK/somiti.dump" somiti
pg_dumpall --globals-only --no-role-passwords --file="$WORK/globals.sql"
# A dump that pg_restore can't list is worthless; catch it now, not on restore day.
pg_restore --list "$WORK/somiti.dump" > /dev/null
SIZE=$(du -h "$WORK/somiti.dump" | cut -f1)

store() {
  local repo="$1"
  restic -r "$repo" cat config > /dev/null 2>&1 || restic -r "$repo" init
  (cd "$WORK" && restic -r "$repo" backup --host somiti --tag nightly somiti.dump globals.sql)
  restic -r "$repo" forget --host somiti --group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 24 --keep-yearly 10 --prune
  # Read back a tenth of the data once a week (Fridays), to catch a damaged repository early.
  if [ "$(date +%u)" = "5" ]; then restic -r "$repo" check --read-data-subset=10%; fi
}

echo "[backup] saving on this server"
store "$LOCAL_REPO"
if [ -n "${RESTIC_REPOSITORY:-}" ]; then
  echo "[backup] saving off-site"
  store "$RESTIC_REPOSITORY"
else
  echo "[backup] WARNING: RESTIC_REPOSITORY is not set, so there is no off-site copy" >&2
  alert "Backup ${STAMP} has no off-site copy: RESTIC_REPOSITORY is not set."
fi

echo "[backup] ${STAMP}: done (${SIZE})"
ping_hc ""

#!/bin/bash
# One backup run.   backup.sh [tag]
#   tag: nightly (default, from the scheduler), daytime (every 2 hours in
#   office hours), pre-deploy (deploy.sh), pre-restore (restore.sh), or
#   manual (by hand, e.g. before and after an import).
#   LOCAL_ONLY=1 skips the off-site copy (restore.sh uses it for pre-restore,
#   so a copy of an empty database never lands in the locked off-site bucket).
#   Runs one at a time: a second run waits up to 30 minutes for the first.
#   A database with no somiti in it yet is saved as tag "empty", on this
#   server only, so restore.sh can never pick it by mistake.
#   If the off-site copy fails, the local copy is still made, then the run
#   reports failure.
#
#   1. pg_dump the somiti database and the roles list.
#   2. Store both, encrypted by restic (RESTIC_PASSWORD), in a repository on
#      this server (/backups/local) and, if RESTIC_REPOSITORY is set, off-site.
#   3. Thin out the copies on this server only (see keep_policy). The server
#      never deletes anything off-site, so a break-in here can't wipe the
#      off-site copies (protect them further with a bucket lock, see runbook).
#   4. Ping HEALTHCHECK_PING_URL; any failure pings /fail and alerts ntfy.
#
# Dumps run as the postgres superuser: row-level security would hide every
# row from any other role, and the dump would come out empty.
set -Eeuo pipefail


TAG="${1:-nightly}"
case "$TAG" in nightly|daytime|pre-deploy|pre-restore|manual) ;; *) echo "unknown tag: $TAG" >&2; exit 2 ;; esac
OFFSITE_FAILED=0
KIND="$TAG"  # what was asked for; TAG may become "empty" below
LOCAL_REPO=/backups/local
STAMP=$(date +%Y-%m-%dT%H%M)
# A fixed folder, so every snapshot has the same paths.
WORK=/var/tmp/somiti-backup
STEP="starting"

ping_hc() {
  [ -n "${HEALTHCHECK_PING_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${HEALTHCHECK_PING_URL}$1" || true
}
alert() {
  [ -n "${ALERT_NTFY_URL:-}" ] || return 0
  curl -fsS -m 10 -o /dev/null -H "Title: Somiti: $1" -H "Priority: high" -H "Tags: rotating_light" \
    -d "$2" "$ALERT_NTFY_URL" || true
}
# Runs on every exit: a failure anywhere (functions and subshells included) raises the alarm.
finish() {
  local rc=$?
  # Only the run holding the lock owns the work folder.
  [ "${LOCKED:-0}" = 1 ] && rm -rf "$WORK"
  if [ $rc -ne 0 ]; then
    local msg="Backup ${STAMP} (${TAG}) failed while ${STEP}. Check: docker compose logs backup"
    [ "$OFFSITE_FAILED" = 1 ] && [ "${LOCAL_SAVED:-0}" != 1 ] && msg="Backup ${STAMP} (${TAG}): BOTH copies failed (off-site, and on this server while ${STEP}). There is no new backup. Check: docker compose logs backup"
    [ "$OFFSITE_FAILED" = 1 ] && [ "${LOCAL_SAVED:-0}" = 1 ] && msg="Backup ${STAMP} (${TAG}): the off-site copy failed (the copy on this server was made). Check the R2 keys and: docker compose logs backup"
    echo "[backup] $msg" >&2
    # Only scheduled runs report to healthchecks.io, which expects one a night.
    [ "$KIND" = nightly ] && ping_hc /fail
    alert "backup failed" "$msg"
  fi
}
trap finish EXIT

STEP="waiting for another backup to finish"
exec 9> /backups/.backup.lock
flock -w 1800 9
LOCKED=1

rm -rf "$WORK" && mkdir -p "$WORK" && chmod 700 "$WORK"
[ "$KIND" = nightly ] && ping_hc /start

STEP="dumping the database"
echo "[backup] ${STAMP} (${TAG}): dumping database"
# Uncompressed: restic compresses and deduplicates, so unchanged rows cost nothing in later copies.
pg_dump --format=custom --compress=0 --file="$WORK/somiti.dump" somiti
pg_dumpall --globals-only --no-role-passwords --file="$WORK/globals.sql"
# A dump that pg_restore can't list is worthless; catch it now, not on restore day.
pg_restore --list "$WORK/somiti.dump" > /dev/null
SIZE=$(du -h "$WORK/somiti.dump" | cut -f1)
STEP="checking whether the database holds a somiti"
has_tenant_table=$(psql -v ON_ERROR_STOP=1 -d somiti -tAc "select to_regclass('public.tenant') is not null")
has_somiti=f
[ "$has_tenant_table" = t ] && has_somiti=$(psql -v ON_ERROR_STOP=1 -d somiti -tAc "select exists (select 1 from tenant)")
if [ "$has_somiti" != t ]; then
  echo "[backup] the database holds no somiti yet: saving as 'empty', on this server only"
  TAG=empty
fi

keep_policy() {
  case "$1" in
    nightly) echo "--keep-daily 14 --keep-weekly 8 --keep-monthly 24 --keep-yearly 10" ;;
    daytime) echo "--keep-within 3d" ;;
    empty) echo "--keep-last 1" ;;
    *) echo "--keep-within 60d" ;;
  esac
}

save() {
  local repo="$1" rc=0
  # Create the repository only when restic says it doesn't exist (exit code 10),
  # never because of a network or password error.
  # (explicit returns: set -e does not apply inside a function called with ||)
  timeout 10m restic -r "$repo" cat config > /dev/null 2>&1 || rc=$?
  if [ $rc -eq 10 ]; then
    timeout 10m restic -r "$repo" init || return 1
  elif [ $rc -ne 0 ]; then
    echo "[backup] can't open repository $repo (restic exit $rc)" >&2; return 1
  fi
  (cd "$WORK" && timeout 60m restic -r "$repo" backup --host somiti --tag "$TAG" somiti.dump globals.sql) || return 1
}

# Off-site first: trouble with the local repository must not cost the off-site copy.
if [ -n "${RESTIC_REPOSITORY:-}" ] && [ "${LOCAL_ONLY:-0}" != 1 ] && [ "$TAG" != empty ]; then
  echo "[backup] saving off-site"
  save "$RESTIC_REPOSITORY" || { OFFSITE_FAILED=1; echo "[backup] the off-site copy FAILED; still saving on this server" >&2; }
elif [ -z "${RESTIC_REPOSITORY:-}" ]; then
  echo "[backup] WARNING: RESTIC_REPOSITORY is not set, so there is no off-site copy" >&2
  [ "$KIND" = nightly ] && alert "no off-site backup" "Backup ${STAMP} has no off-site copy: RESTIC_REPOSITORY is not set."
fi

STEP="saving on this server"
echo "[backup] saving on this server"
save "$LOCAL_REPO"
LOCAL_SAVED=1
STEP="thinning old copies on this server"
for tag in nightly daytime pre-deploy pre-restore manual empty; do
  # shellcheck disable=SC2046
  restic -r "$LOCAL_REPO" forget --host somiti --tag "$tag" --group-by host,tags $(keep_policy "$tag") > /dev/null
done
restic -r "$LOCAL_REPO" prune > /dev/null

if [ "$KIND" = nightly ] && [ "$(date +%u)" = "5" ]; then
  # Fridays: read back a tenth of the data, to catch a damaged repository early.
  STEP="checking the repositories"
  restic -r "$LOCAL_REPO" check --read-data-subset=10%
  [ -z "${RESTIC_REPOSITORY:-}" ] || [ "$OFFSITE_FAILED" = 1 ] || timeout 60m restic -r "$RESTIC_REPOSITORY" check --read-data-subset=10%
fi

# Disk space: warn well before a full disk stops the database.
USED=$(df --output=pcent /backups | tail -1 | tr -dc '0-9')
if [ "${USED:-0}" -ge 85 ]; then
  alert "disk almost full" "The server disk is ${USED}% full. Free space soon or the database will stop."
fi

if [ "$OFFSITE_FAILED" = 1 ]; then STEP="saving off-site"; exit 1; fi
echo "[backup] ${STAMP} (${TAG}): done (${SIZE})"
[ "$KIND" = nightly ] && ping_hc ""
exit 0

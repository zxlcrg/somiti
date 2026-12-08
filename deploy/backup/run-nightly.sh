#!/bin/bash
# The backup schedule (Bangladesh time), checked once a minute:
#   nightly    once a day from BACKUP_TIME (default 02:30), kept for years.
#              If it fails it is retried once an hour, not every minute.
#   daytime    at BACKUP_DAYTIME_HOURS (default every 2 hours, 09-21), so a
#              lost server loses at most ~2 hours of entries. Runs even
#              while a failed nightly is waiting for its retry.
#   restore    a restore test of the off-site copy (or local if none) once a
#   test       week, from Sunday 05:00 (after the 04:00 update reboots).
# "Due and not yet done" (marker files in /backups), so a restart, a reboot
# or a long run delays a job instead of skipping it. A fresh server takes
# its first nightly backup as soon as the backup worker starts.
# On "docker compose stop" a running job is allowed to finish (stop_grace_period).
set -uo pipefail
BACKUP_TIME="${BACKUP_TIME:-02:30}"
BACKUP_DAYTIME_HOURS="${BACKUP_DAYTIME_HOURS:-09 11 13 15 17 19 21}"
NIGHTLY_DONE=/backups/.last-nightly
NIGHTLY_TRIED=/backups/.last-nightly-attempt
RESTORE_MARK=/backups/.last-restore-test
echo "[schedule] nightly from ${BACKUP_TIME}; daytime at ${BACKUP_DAYTIME_HOURS} o'clock; restore test Sundays from 05:00 (${TZ:-UTC})"

STOPPING=0
trap 'STOPPING=1' TERM INT
# Runs a job in the background and waits for it, so a stop signal is noticed
# but the job itself is left to finish.
run() {
  "$@" &
  local child=$!
  while kill -0 "$child" 2> /dev/null; do wait "$child" || true; done
}

last_daytime=""
while [ "$STOPPING" = 0 ]; do
  today=$(date +%F); now=$(date +%H:%M); hour=$(date +%H); minute=$(date +%M); epoch=$(date +%s)

  if [[ ! "$now" < "$BACKUP_TIME" ]] && [ "$(cat "$NIGHTLY_DONE" 2> /dev/null)" != "$today" ] \
     && [ $((epoch - $(cat "$NIGHTLY_TRIED" 2> /dev/null || echo 0))) -ge 3600 ]; then
    echo "$epoch" > "$NIGHTLY_TRIED"
    run bash -c "backup.sh nightly && echo $today > $NIGHTLY_DONE"
  fi

  [ "$STOPPING" = 1 ] && break
  if [ "$minute" = "00" ] && [[ " $BACKUP_DAYTIME_HOURS " == *" $hour "* ]] && [ "$last_daytime" != "$today $hour" ]; then
    last_daytime="$today $hour"
    run backup.sh daytime
  fi

  [ "$STOPPING" = 1 ] && break
  week=$(date +%G-%V)
  if [ "$(date +%u)" = 7 ] && [[ ! "$(date +%H:%M)" < "05:00" ]] && [ "$(cat "$RESTORE_MARK" 2> /dev/null)" != "$week" ]; then
    echo "$week" > "$RESTORE_MARK"
    from=local; [ -n "${RESTIC_REPOSITORY:-}" ] && from=offsite
    run restore-test.sh --from "$from"
  fi

  [ "$STOPPING" = 1 ] && break
  sleep $((60 - $(date +%-S))) &
  wait $! || true
done
echo "[schedule] stopped"

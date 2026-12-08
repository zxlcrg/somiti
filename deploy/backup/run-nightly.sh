#!/bin/bash
# The backup schedule (Bangladesh time), checked once a minute:
#   nightly    once a day from BACKUP_TIME (default 02:30), kept for years
#   daytime    at BACKUP_DAYTIME_HOURS (default every 2 hours, 09-21), so a
#              lost server loses at most ~2 hours of entries
#   restore    a restore test of the off-site copy (or local if none) once a
#   test       week, from Sunday 05:00; alerts on failure
# "Due and not yet done" (marker files in /backups), so a restart, a reboot
# or a long run delays a job instead of skipping it. A fresh server takes
# its first nightly backup as soon as the backup worker starts.
# Each script raises its own alarm when it fails.
set -uo pipefail
BACKUP_TIME="${BACKUP_TIME:-02:30}"
BACKUP_DAYTIME_HOURS="${BACKUP_DAYTIME_HOURS:-09 11 13 15 17 19 21}"
NIGHTLY_MARK=/backups/.last-nightly
RESTORE_MARK=/backups/.last-restore-test
echo "[schedule] nightly from ${BACKUP_TIME}; daytime at ${BACKUP_DAYTIME_HOURS} o'clock; restore test Sundays from 05:00 (${TZ:-UTC})"

while true; do
  today=$(date +%F); now=$(date +%H:%M); hour=$(date +%H); minute=$(date +%M)
  if [[ ! "$now" < "$BACKUP_TIME" ]] && [ "$(cat "$NIGHTLY_MARK" 2>/dev/null)" != "$today" ]; then
    backup.sh nightly && echo "$today" > "$NIGHTLY_MARK"
  elif [ "$minute" = "00" ] && [[ " $BACKUP_DAYTIME_HOURS " == *" $hour "* ]]; then
    backup.sh daytime || true
  fi
  # The restore test: once per ISO week, from Sunday 05:00 (after the 04:00 update reboots).
  week=$(date +%G-%V)
  if [ "$(date +%u)" = 7 ] && [[ ! "$(date +%H:%M)" < "05:00" ]] && [ "$(cat "$RESTORE_MARK" 2>/dev/null)" != "$week" ]; then
    from=local; [ -n "${RESTIC_REPOSITORY:-}" ] && from=offsite
    restore-test.sh --from "$from" || true
    echo "$week" > "$RESTORE_MARK"
  fi
  sleep $((60 - $(date +%-S)))
done

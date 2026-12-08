#!/bin/bash
# The backup schedule (Bangladesh time), checked once a minute:
#   BACKUP_TIME (default 02:30)          nightly backup, kept for years
#   BACKUP_DAYTIME_HOURS (default 09..21 every 2 hours)
#                                        daytime backups, so a lost server
#                                        loses at most ~2 hours of entries
#   Sunday 04:00                         restore test of the off-site copy
#                                        (or local if there is none); alerts on failure
# A failed run does not stop the schedule; each script raises its own alarm.
set -uo pipefail
BACKUP_TIME="${BACKUP_TIME:-02:30}"
BACKUP_DAYTIME_HOURS="${BACKUP_DAYTIME_HOURS:-09 11 13 15 17 19 21}"
echo "[schedule] nightly at ${BACKUP_TIME}; daytime at ${BACKUP_DAYTIME_HOURS} o'clock; restore test Sundays 04:00 (${TZ:-UTC})"
while true; do
  sleep $((60 - $(date +%-S)))
  now=$(date +%H:%M); hour=$(date +%H); minute=$(date +%M)
  if [ "$now" = "$BACKUP_TIME" ]; then
    backup.sh nightly || true
  elif [ "$minute" = "00" ] && [[ " $BACKUP_DAYTIME_HOURS " == *" $hour "* ]]; then
    backup.sh daytime || true
  fi
  if [ "$(date +%u)" = "7" ] && [ "$now" = "04:00" ]; then
    from=local; [ -n "${RESTIC_REPOSITORY:-}" ] && from=offsite
    restore-test.sh --from "$from" || true
  fi
done

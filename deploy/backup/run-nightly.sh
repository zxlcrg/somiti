#!/bin/bash
# Sleeps until BACKUP_TIME (Asia/Dhaka, HH:MM) every day, then runs backup.sh.
# A failed backup does not stop the loop; backup.sh raises the alarm itself.
set -uo pipefail
BACKUP_TIME="${BACKUP_TIME:-02:30}"
echo "[backup] nightly backups at ${BACKUP_TIME} (${TZ:-UTC})"
while true; do
  now=$(date +%s)
  next=$(date -d "today ${BACKUP_TIME}" +%s)
  if [ "$next" -le "$now" ]; then next=$(date -d "tomorrow ${BACKUP_TIME}" +%s); fi
  sleep $((next - now))
  backup.sh || true
done

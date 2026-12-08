#!/bin/bash
# Deploys the current main branch:
#   1. pull the code   2. keep the running image as "previous", build new ones
#   3. back up the database (always, once it holds data)   4. apply migrations
#   5. start/refresh everything   6. wait until healthy; if the new app never
#      gets healthy, put the previous one back   7. clean old images
# Run from anywhere: ./deploy/scripts/deploy.sh
# The site is down for ~10-30 seconds while the app container is swapped:
# deploy outside collection hours.
# If migrations fail, the old app keeps running and nothing is lost.
# Migrations only go forward: undoing one means restoring the pre-deploy backup.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "deploy/.env is missing: run ./scripts/gen-secrets.sh first" >&2; exit 1; }
C="docker compose -f compose.prod.yml --env-file .env"

FROM_SHA=$(git -C .. rev-parse --short HEAD)
if [ "${SKIP_PULL:-0}" != 1 ]; then
  echo "== Pulling the latest code"
  git -C .. pull --ff-only
fi

# Keep the image the app is running right now (not just whatever was built last).
had_app=0
running=$($C ps -q app 2>/dev/null || true)
if [ -n "$running" ]; then
  docker tag "$(docker inspect -f '{{.Image}}' "$running")" somiti-app:previous
  had_app=1
fi
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  echo "== Building"
  $C build
fi

echo "== Starting the database"
$C up -d --wait db

# A separate step, so a failing check stops the deploy instead of skipping the backup.
has_data=$($C exec -T db psql -U postgres -d somiti -tAc "select to_regclass('drizzle.__drizzle_migrations') is not null")
if [ "$has_data" = t ]; then
  echo "== Backing up before migrating"
  # Must succeed: no migration runs without a fresh backup.
  $C run --rm --no-deps backup backup.sh pre-deploy
fi

echo "== Applying migrations"
if ! $C run --rm migrate; then
  # Leave "latest" pointing at what is running, so nothing starts the untested image.
  [ "$had_app" = 1 ] && docker tag somiti-app:previous somiti-app:latest
  echo "!! Migrations failed. The app keeps running the old version; nothing was changed." >&2
  exit 1
fi

echo "== Starting the app"
if ! $C up -d --wait --wait-timeout 180 app; then
  echo "!! The new app did not become healthy. Last log lines:" >&2
  $C logs --tail 40 app >&2 || true
  if [ "$had_app" = 1 ]; then
    echo "!! Putting the previous version back." >&2
    docker tag somiti-app:previous somiti-app:latest
    $C up -d --wait --wait-timeout 180 app || { echo "!! The rollback failed too. The site is down: see the runbook, section 7." >&2; exit 2; }
    echo "!! Rolled back the app to the version from ${FROM_SHA}. Migrations from this deploy stay applied." >&2
  fi
  exit 1
fi
$C up -d caddy backup

echo "== Checking"
$C exec -T app wget -q -O - http://127.0.0.1:3000/api/health; echo
$C ps

echo "== Removing unused images"
docker image prune -f > /dev/null
docker builder prune -f --filter until=168h > /dev/null 2>&1 || true
echo "Deployed $(git -C .. rev-parse --short HEAD) (was ${FROM_SHA})."

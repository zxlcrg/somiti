#!/bin/bash
# Deploys the current main branch:
#   1. pull the code   2. build images   3. back up the database (if it exists)
#   4. apply migrations   5. start/refresh everything   6. wait until healthy
# Run from anywhere: ./deploy/scripts/deploy.sh
# If migrations fail, the app keeps running the old version and nothing is lost.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "deploy/.env is missing: run ./scripts/gen-secrets.sh first" >&2; exit 1; }
C="docker compose -f compose.prod.yml --env-file .env"

if [ "${SKIP_PULL:-0}" != 1 ]; then
  echo "== Pulling the latest code"
  git -C .. pull --ff-only
fi

if [ "${SKIP_BUILD:-0}" != 1 ]; then
  echo "== Building"
  $C build
fi

echo "== Starting the database"
$C up -d --wait db

if [ -n "$($C ps -q backup 2>/dev/null)" ]; then
  echo "== Backing up before migrating"
  $C exec -T backup backup.sh
fi

echo "== Applying migrations"
$C run --rm migrate

echo "== Starting the app, HTTPS and backups"
$C up -d --wait app
$C up -d caddy backup

echo "== Checking"
$C exec -T app wget -q -O - http://127.0.0.1:3000/api/health; echo
$C ps
echo "Deployed $(git -C .. rev-parse --short HEAD)."

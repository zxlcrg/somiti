#!/bin/bash
# Creates deploy/.env with fresh random secrets. Refuses to overwrite an
# existing one: replacing MEMBER_DATA_KEY or RESTIC_PASSWORD on a running
# server would make stored NIDs and existing backups unreadable.
#   ./scripts/gen-secrets.sh app.amarsomiti.com you@example.com
set -euo pipefail
cd "$(dirname "$0")/.."
[ ! -e .env ] || { echo "deploy/.env already exists; not touching it." >&2; exit 1; }
DOMAIN="${1:-}"; EMAIL="${2:-}"
[ -n "$DOMAIN" ] && [ -n "$EMAIL" ] || { echo "usage: $0 <domain> <email>" >&2; exit 2; }
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "domain should look like app.example.com" >&2; exit 2; }
[[ "$EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "email should look like you@example.com" >&2; exit 2; }

rand() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-"${1:-40}"; }
key32() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'; }

umask 077
sed \
  -e "s|^DOMAIN=.*|DOMAIN=${DOMAIN}|" \
  -e "s|^ACME_EMAIL=.*|ACME_EMAIL=${EMAIL}|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(rand)|" \
  -e "s|^OWNER_DB_PASSWORD=.*|OWNER_DB_PASSWORD=$(rand)|" \
  -e "s|^APP_DB_PASSWORD=.*|APP_DB_PASSWORD=$(rand)|" \
  -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(key32)|" \
  -e "s|^MEMBER_DATA_KEY=.*|MEMBER_DATA_KEY=$(key32)|" \
  -e "s|^RESTIC_PASSWORD=.*|RESTIC_PASSWORD=$(rand 48)|" \
  -e "s|^ALERT_NTFY_URL=.*|ALERT_NTFY_URL=https://ntfy.sh/somiti-$(rand 24 | tr 'A-Z' 'a-z')|" \
  .env.example > .env
chmod 600 .env
echo "Wrote deploy/.env (only you can read it)."
echo
echo "Copy these two into a password manager AND onto paper (with the check code):"
for k in MEMBER_DATA_KEY RESTIC_PASSWORD; do
  v=$(grep "^$k=" .env | cut -d= -f2-)
  echo "  $k=$v   (check code: $(printf %s "$v" | sha256sum | cut -c1-8))"
done
echo "Then fill in RESTIC_REPOSITORY and BACKUP_S3_* for the off-site copy (see the runbook)."

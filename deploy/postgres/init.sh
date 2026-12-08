#!/bin/bash
# Runs once, when the Postgres data directory is first created.
# Creates the two Somiti roles with the passwords from deploy/.env.
#   somiti_owner owns the tables and runs migrations.
#   somiti_app is what the app logs in as: owns nothing, can't bypass row-level security.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username postgres \
  -v owner_pw="$OWNER_DB_PASSWORD" -v app_pw="$APP_DB_PASSWORD" <<'SQL'
CREATE ROLE somiti_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE somiti_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE somiti OWNER somiti_owner;
\connect somiti
ALTER SCHEMA public OWNER TO somiti_owner;
REVOKE ALL ON DATABASE somiti FROM PUBLIC;
GRANT CONNECT ON DATABASE somiti TO somiti_owner, somiti_app;
SQL

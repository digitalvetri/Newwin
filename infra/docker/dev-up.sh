#!/usr/bin/env bash
# Starts the full local stack from a clean clone: secrets, folders, build, migrate, demo data.
# Extra arguments go to "docker compose up", e.g. dev-up.sh --build
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p secrets .dev/second-disk/wal .dev/files-disk/files .dev/drive-standin
# Development only: the containers run as different users (postgres 999, node 1000).
chmod 0777 .dev/second-disk/wal .dev/files-disk/files

new_secret() { # name, generator
  if [ ! -s "secrets/$1" ]; then
    umask 077
    eval "$2" > "secrets/$1"
    echo "created secrets/$1"
  fi
  chmod 0644 "secrets/$1" # dev only: the app containers do not run as root
}
for s in db_owner_password app_db_password backup_db_password; do new_secret "$s" "openssl rand -hex 24"; done
for s in field_key index_key session_key; do new_secret "$s" "openssl rand -hex 32"; done
# Not used until later slices; placeholders keep compose.yml's secret list valid.
new_secret drive_service_account "echo DUMMY-not-a-service-account"
new_secret tunnel_token "echo DUMMY-not-a-tunnel-token"

[ -f .env.app ] || cp app.dev.env .env.app
# An .env.app from an earlier slice may lack newer keys; say which, rather than start half-configured.
missing=$(grep -oE '^[A-Z_]+=' app.dev.env | while read -r k; do grep -q "^$k" .env.app || echo "${k%=}"; done)
if [ -n "$missing" ]; then
  echo "infra/docker/.env.app is missing: $missing (copy them from app.dev.env)" >&2
  exit 1
fi

exec docker compose --env-file dev.env -f compose.yml -f compose.dev.yml up --wait "$@"

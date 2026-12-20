#!/bin/sh
# Test site only (decision 0023). Makes each secret once, on the server, in a private volume, and
# gives the files volume to the API's user. A secret that exists is never changed or printed.
set -eu
[ "${APP_ENV:-}" = staging ] || { echo "init-volumes runs for APP_ENV=staging only" >&2; exit 1; }
umask 022
for name in db_owner_password app_db_password backup_db_password field_key index_key session_key; do
  file="/run/secrets/$name"
  if [ -s "$file" ]; then echo "$name: kept"; continue; fi
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$file.new"
  [ "$(wc -c < "$file.new")" -eq 64 ] || { echo "$name: could not be made" >&2; exit 1; }
  mv "$file.new" "$file"
  echo "$name: made"
done
chown 1000:1000 /files

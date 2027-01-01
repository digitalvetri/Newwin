#!/bin/sh
# Live site on Coolify (decision 0025). Runs before anything else, as root, and stops the whole start
# when a backup value is missing or wrong: the live site never runs without backups (rule 8).
# It makes each secret once, on the server. A secret that exists is never changed or printed.
#   /secrets/app     what the API and the worker may read
#   /secrets/owner   the database owner, the backup role, the Google Drive account
#   /config          the copy that goes into the encrypted settings backup, in the layout restore.sh reads
#   /backup          where backups wait before and after they are copied off the server
set -eu
stop() { echo "init-live: $1" >&2; exit 1; }
[ "${APP_ENV:-}" = production ] || stop "runs for APP_ENV=production only"

count=0
for key in $(printf '%s' "${AGE_PUBLIC_KEYS:-}" | tr ',' ' '); do
  printf '%s\n' "$key" | grep -Eq '^age1[a-z0-9]{58}$' || stop "AGE_PUBLIC_KEYS holds something that is not an age public key"
  count=$((count + 1))
done
[ "$count" -ge 2 ] || stop "AGE_PUBLIC_KEYS needs the public keys of two named people; found $count"
first=${AGE_PUBLIC_KEYS%%,*}
case ",${AGE_PUBLIC_KEYS#*,}," in *",$first,"*) stop "AGE_PUBLIC_KEYS holds the same key twice" ;; esac
case "${BACKUP_REMOTE:-}" in drive:?*) ;; *) stop "BACKUP_REMOTE must be a folder of the Google Shared Drive, such as drive:newwin-backups" ;; esac
[ -n "${DRIVE_SHARED_DRIVE_ID:-}" ] || stop "DRIVE_SHARED_DRIVE_ID is not set"
case "${HEARTBEAT_URL:-}" in https://*) ;; *) stop "HEARTBEAT_URL must be the https address of the outside monitor" ;; esac

mkdir -p /secrets/app /secrets/owner /config/secrets /backup/wal
make_secret() { # folder name
  file="/secrets/$1/$2"
  if [ -s "$file" ]; then echo "$2: kept"; return; fi
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$file.new"
  [ "$(wc -c < "$file.new")" -eq 64 ] || stop "$2 could not be made"
  mv "$file.new" "$file"
  echo "$2: made"
}
# A new key on an old database would leave every saved ID unreadable, so this stops instead.
if [ -s /pgdata/PG_VERSION ]; then
  for name in app/app_db_password app/field_key app/index_key app/session_key owner/db_owner_password owner/backup_db_password; do
    [ -s "/secrets/$name" ] || stop "$name is gone but the database is there. Put the secrets back from the backup; do not make new ones"
  done
fi
for name in app_db_password field_key index_key session_key; do make_secret app "$name"; done
for name in db_owner_password backup_db_password; do make_secret owner "$name"; done

printf '%s' "${DRIVE_SERVICE_ACCOUNT_B64:-}" | base64 -d > /secrets/owner/drive_service_account.new 2>/dev/null || stop "DRIVE_SERVICE_ACCOUNT_B64 is not base64"
grep -q '"private_key"' /secrets/owner/drive_service_account.new || stop "DRIVE_SERVICE_ACCOUNT_B64 is not a Google service account file"
mv /secrets/owner/drive_service_account.new /secrets/owner/drive_service_account

# Only the backup service, over this site's own network, may copy the whole database.
cat > /secrets/owner/pg_hba.conf <<'HBA'
local   all          all                           trust
host    all          all            127.0.0.1/32   trust
local   replication  all                           trust
host    replication  newwin_backup  all            scram-sha-256
host    all          all            all            scram-sha-256
HBA

# uid 999 is postgres in the database image; uid 1000 is the user of every New Win image.
chown 1000:1000 /secrets/app /secrets/app/* /files
chmod 700 /secrets/app && chmod 400 /secrets/app/*
chown 999:1000 /secrets/owner/db_owner_password /secrets/owner/backup_db_password /secrets/owner/pg_hba.conf
chmod 440 /secrets/owner/db_owner_password /secrets/owner/backup_db_password /secrets/owner/pg_hba.conf
chown 0:0 /secrets/owner/drive_service_account
chmod 400 /secrets/owner/drive_service_account
chmod 755 /secrets/owner

cp /secrets/app/* /config/secrets/
cp /secrets/owner/db_owner_password /secrets/owner/backup_db_password /secrets/owner/drive_service_account /config/secrets/
# What restore.sh needs to start the same system on any computer with Docker.
cat > /config/.env <<'ENV'
PG_MINOR=6
REGISTRY=ghcr.io/digitalvetri/newwin
TAG=FILL
SECOND_DISK=/srv/newwin/second-disk
FILES_DISK=/srv/newwin/files
CLAMAV_TAG=1.4.3
CLOUDFLARED_TAG=FILL
AGE_PUBLIC_KEYS=FILL
BACKUP_REMOTE=FILL
HEARTBEAT_URL=FILL
ENV
cat > /config/.env.app <<'ENV'
APP_ENV=production
PGHOST=db
PGPORT=5432
PGDATABASE=newwin
PGUSER=newwin_app
APP_DB_PASSWORD_FILE=/run/secrets/app_db_password
FIELD_KEY_FILE=/run/secrets/field_key
INDEX_KEY_FILE=/run/secrets/index_key
SESSION_KEY_FILE=/run/secrets/session_key
PROVIDER_AADHAAR=off
PROVIDER_PAN=off
PROVIDER_CREDIT_BUREAU=off
PROVIDER_MESSAGING=off
COOKIE_SECURE=true
TRUST_PROXY=true
FILES_DIR=/files
SCAN_PROVIDER=clamd
CLAMD_HOST=scan
CLAMD_PORT=3310
ENV
chown -R 0:0 /config && chmod 700 /config /config/secrets && chmod 400 /config/secrets/* /config/.env /config/.env.app

chown 999:999 /backup/wal
[ -f /backup/.newwin-second-disk ] || echo "Backups wait here before they are copied to Google Drive" > /backup/.newwin-second-disk
echo "init-live: ready"

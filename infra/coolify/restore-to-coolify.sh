#!/usr/bin/env bash
# Brings the live Coolify site back from its encrypted copies (decision 0025; guide:
# docs/runbooks/go-live-coolify.md). Run on the server that runs Coolify, as root, from this
# repository at the version that was live. Afterwards press Deploy in Coolify.
#
#   infra/coolify/restore-to-coolify.sh --app <Coolify application id> --old-site-stopped \
#       --source drive:newwin-backups --drive-sa <service account file> --identity <age key file> \
#       [--target-time "2027-01-18 10:00:00+05:30"]
#
# It restores and checks the copy away from the site with office-server/restore.sh, then fills the
# app's own storage. It never writes over a database: it stops if the app already has one.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
say() { printf '[to-coolify] %s\n' "$*"; }
die() { printf '[to-coolify] STOPPED: %s\n' "$*" >&2; exit 1; }
APP="" STOPPED=0 PASS=()
while [[ $# -gt 0 ]]; do
  case $1 in
    --app) APP=$2; shift 2 ;;
    --old-site-stopped) STOPPED=1; shift ;;
    --source | --identity | --drive-sa | --target-time) PASS+=("$1" "$2"); shift 2 ;;
    *) die "unknown option $1 (see the top of this file)" ;;
  esac
done
[[ $APP =~ ^[a-z0-9-]+$ ]] || die "--app is required: the id in the app's Coolify address"
[[ $STOPPED -eq 1 ]] || die "stop the site in Coolify first, then pass --old-site-stopped: two copies must never take payments at once"
[[ ${#PASS[@]} -gt 0 ]] || die "--source and --identity are required"
cd "$ROOT"
V="${APP}_live-"
[[ -z $(docker ps -q --filter volume="${V}db") ]] || die "the site is still running: press Stop in Coolify"
if docker volume inspect "${V}db" >/dev/null 2>&1 && docker run --rm -v "${V}db:/d:ro" postgres:16.6 test -e /d/PG_VERSION; then
  die "${V}db already holds a database. Copy it to another volume and check the copy, then remove it (guide, \"Bring it back\")"
fi

say "building the images of this version"
builds=()
for t in backup api worker pdf web; do
  docker build -q -f infra/docker/Dockerfile --target "$t" -t "nwlive-local/$t:restore" . >/dev/null & builds+=($!)
done
for b in "${builds[@]}"; do wait "$b" || die "an image did not build (above)"; done

R=nwlive-restore
W=$(mktemp -d "${TMPDIR:-/tmp}/nwrestore.XXXXXX"); W=$(cd "$W" && pwd -P); chmod 700 "$W"
S=$W/infra/docker
DC=(docker compose -p "$R" --env-file "$S/restore.env" -f "$S/compose.yml" -f "$S/rented.yml")
done_with() { # decrypted data and keys never stay behind
  "${DC[@]}" down -v >/dev/null 2>&1 || true
  docker run --rm -u 0 -v "$W:/w" nwlive-local/backup:restore find /w -mindepth 1 -delete || echo "[to-coolify] FAILED to wipe $W: it holds decrypted data; remove it" >&2
  rmdir "$W" || true
}
trap done_with EXIT
# A copy, so this folder's own settings and secrets are neither read nor changed.
mkdir -p "$W/infra" "$W/disks/second-disk/wal" "$W/disks/files"
cp -R infra/docker infra/office-server "$W/infra/"
rm -rf "$S/secrets" "$S/.env" "$S/.env.app" "$S/.dev"
echo "Work folder of a restore" >"$W/disks/second-disk/.newwin-second-disk"
docker run --rm -u 0 -v "$W/disks/second-disk/wal:/w" nwlive-local/backup:restore chown 999:999 /w
printf '%s\n' PG_MINOR=6 REGISTRY=nwlive-local TAG=restore "SECOND_DISK=$W/disks/second-disk" "FILES_DISK=$W/disks/files" \
  CLAMAV_TAG=1.4.3 CLOUDFLARED_TAG=unused AGE_PUBLIC_KEYS=unused BACKUP_REMOTE=unused HEARTBEAT_URL=unused >"$S/restore.env"
# A rented server has no second disk to take out, so the folder is mounted plainly.
cat >"$S/rented.yml" <<Y
services:
  db:
    volumes: [{ type: bind, source: "$W/disks", target: /host-disks, bind: { propagation: rprivate } }]
Y
RESTORE_PROJECT=$R COMPOSE_FILES="-f compose.yml -f rented.yml" "$W/infra/office-server/restore.sh" "${PASS[@]}" --env-file restore.env --old-office-stopped

say "filling the app's storage (${V}*)"
"${DC[@]}" stop -t 60 >/dev/null 2>&1 || die "the restored copy did not stop cleanly"
for v in db files secrets-app secrets-owner backup; do
  docker volume inspect "$V$v" >/dev/null 2>&1 ||
    docker volume create --label com.docker.compose.project="$APP" --label com.docker.compose.volume="live-$v" "$V$v" >/dev/null
done
# The first start of the site (init-live.sh) gives every file its owner and rights.
docker run --rm -u 0 -v "$W:/w:ro" -v "${R}_db_data:/from:ro" -v "${V}db:/db" -v "${V}files:/files" \
  -v "${V}secrets-app:/app" -v "${V}secrets-owner:/owner" -v "${V}backup:/backup" nwlive-local/backup:restore bash -ec '
  set -o pipefail
  cd /w/infra/docker/secrets
  cp app_db_password field_key index_key session_key /app/
  cp db_owner_password backup_db_password /owner/
  cp -a /w/disks/files/files/. /files/
  mkdir -p /backup/wal && cp -a /w/disks/second-disk/wal/. /backup/wal/
  # PG_VERSION last: a copy cut short is then never taken for a database.
  cd /from && tar -cf - --exclude=./PG_VERSION . | tar -xf - -C /db
  cp -a PG_VERSION /db/
  chown 999:999 /db; chmod 700 /db; test "$(cat /db/PG_VERSION)" = 16'
say "DONE. Press Deploy in Coolify, then check the site before anyone uses it"

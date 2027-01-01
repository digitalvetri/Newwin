#!/usr/bin/env bash
# Full restore from the encrypted backups (§34.4, runbook docs/runbooks/restore.md).
# Works on the office computer or on any other computer with Docker and this repository at the
# released tag. Needs only: the backup copies (Google Shared Drive, or a folder), one named
# person's age private key, and for Drive the service account file.
#
#   infra/office-server/restore.sh --source drive:<folder> --drive-sa <file> --identity <age key file> \
#       --old-office-stopped [--target-time "2026-12-18 10:00:00+05:30"] [--env-file .env]
#
# What it does, in order, and stops with the reason at the first failure (rule 8):
#   1. refuses if any NEW WIN container is running here, or if --old-office-stopped is not given:
#      two copies of the CRM must never take payments at the same time;
#   2. copies the encrypted backups to a work folder and decrypts them with the private key;
#   3. puts back secrets/ and the .env files from the newest settings copy (only those missing here);
#   4. unpacks the newest full backup (or the newest before --target-time) into a new database
#      volume and replays the change log up to the end (or to --target-time);
#   5. puts back the uploaded files;
#   6. starts the CRM without the tunnel and without the backup service;
#   7. runs reconciliation and a health check, and prints row counts.
# The tunnel and the backup service are started by hand afterwards (runbook steps 9 and 10).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
DOCKER_DIR=$(cd "$HERE/../docker" && pwd)
SOURCE="" IDENTITY="" DRIVE_SA="" TARGET_TIME="" OLD_STOPPED=0 KEEP_WORK=0
ENV_FILE=".env"
COMPOSE_FILES=${COMPOSE_FILES:--f compose.yml}
WORK=${RESTORE_WORK:-$DOCKER_DIR/.restore-work}
# Another name only for a test restore beside a running copy (infra/coolify/rehearse-live.sh).
PROJECT=${RESTORE_PROJECT:-newwin}

say() { printf '[restore] %s\n' "$*"; }
die() { printf '[restore] STOPPED: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case $1 in
    --source) SOURCE=$2; [[ $SOURCE == drive:* ]] || SOURCE=$(cd "$2" 2>/dev/null && pwd -P) || die "source folder $2 not found"; shift 2 ;;
    --identity) IDENTITY=$(realpath "$2"); shift 2 ;;
    --drive-sa) DRIVE_SA=$(realpath "$2"); shift 2 ;;
    --target-time) TARGET_TIME=$2; shift 2 ;;
    --env-file) ENV_FILE=$2; shift 2 ;;
    --old-office-stopped) OLD_STOPPED=1; shift ;;
    --keep-work) KEEP_WORK=1; shift ;;
    *) die "unknown option $1 (see the top of this file)" ;;
  esac
done

[[ -n $SOURCE ]] || die "--source is required (drive:<folder> or a folder holding base/ wal/ files/ config/)"
[[ -f $IDENTITY ]] || die "--identity must be an age private key file (kept by a named person, never on Drive)"
[[ $OLD_STOPPED -eq 1 ]] || die "confirm the old office computer is off or its tunnel stopped, then pass --old-office-stopped"
command -v docker >/dev/null || die "Docker is not installed"
cd "$DOCKER_DIR"

dc() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" $COMPOSE_FILES "$@"; }

# ---------- 1. nothing may be running ----------
running=$(docker ps --filter label=com.docker.compose.project=$PROJECT --format '{{.Names}}')
[[ -z $running ]] || die "NEW WIN containers are running here: $(echo $running). Stop them first (docker compose down, without -v)"
if docker volume inspect "${PROJECT}_db_data" >/dev/null 2>&1; then
  die "a database volume (${PROJECT}_db_data) already exists here. The restore never writes over a database: if this computer's database is the one being replaced, move it aside first (runbook step 4)"
fi

# The backup image has age, rclone and tar; the database image restores the data folder.
REGISTRY_TAG_FILE=$ENV_FILE
[[ -f $REGISTRY_TAG_FILE ]] || REGISTRY_TAG_FILE=/dev/null
envval() { grep -E "^$1=" "$REGISTRY_TAG_FILE" | tail -1 | cut -d= -f2-; }
BACKUP_IMAGE=${BACKUP_IMAGE:-$(envval REGISTRY)/backup:$(envval TAG)}
[[ $BACKUP_IMAGE != /backup: ]] || die "set BACKUP_IMAGE (e.g. ghcr.io/<owner>/newwin/backup:<tag>) or give an --env-file with REGISTRY and TAG"

# The decrypt containers write as root, so the work folder (decrypted data and secrets) is
# wiped through the same image: an admin in the docker group is not root on the host.
wipe_work() {
  [[ -e $WORK ]] || return 0
  docker run --rm -u 0 --network none -v "$WORK:/work" "$BACKUP_IMAGE" \
    sh -c 'find /work -mindepth 1 -delete' || { echo "[restore] FAILED to wipe $WORK: it holds decrypted data; remove it as root" >&2; return 1; }
  rmdir "$WORK" || { echo "[restore] FAILED to remove $WORK" >&2; return 1; }
}
wipe_work
mkdir -p "$WORK/enc" "$WORK/base" "$WORK/wal" "$WORK/files" "$WORK/config"
chmod 700 "$WORK"
cleanup() { if [[ $KEEP_WORK -eq 0 ]]; then wipe_work; fi; }
trap cleanup EXIT

tool() { docker run --rm -u 0 --network none -v "$WORK:/work" -v "$IDENTITY:/key:ro" "$BACKUP_IMAGE" bash -ec "$1"; }

# ---------- 2. copy and decrypt ----------
if [[ $SOURCE == drive:* ]]; then
  [[ -f $DRIVE_SA ]] || die "--drive-sa (the Drive service account file) is required for a drive: source"
  [[ -n ${DRIVE_SHARED_DRIVE_ID:-} ]] || die "set DRIVE_SHARED_DRIVE_ID (the Shared Drive's id)"
  say "copying from Google Drive $SOURCE"
  docker run --rm -u 0 -v "$WORK:/work" -v "$DRIVE_SA:/sa.json:ro" \
    -e RCLONE_CONFIG_DRIVE_TYPE=drive -e RCLONE_CONFIG_DRIVE_SCOPE=drive.readonly \
    -e RCLONE_CONFIG_DRIVE_SERVICE_ACCOUNT_FILE=/sa.json -e RCLONE_CONFIG_DRIVE_TEAM_DRIVE="$DRIVE_SHARED_DRIVE_ID" \
    "$BACKUP_IMAGE" rclone copy "$SOURCE" /work/enc --transfers 8
else
  [[ -d $SOURCE ]] || die "source folder $SOURCE not found"
  say "copying from folder $SOURCE"
  cp -a "$SOURCE/." "$WORK/enc/"
fi
for d in base wal config; do
  [[ -n $(ls -A "$WORK/enc/$d" 2>/dev/null) ]] || die "the backup copy has no $d/ files"
done
say "copied: $(ls "$WORK/enc/base" | wc -l) full, $(ls "$WORK/enc/wal" | wc -l) change log, $(ls "$WORK/enc/files" 2>/dev/null | wc -l) file archives, $(ls "$WORK/enc/config" | wc -l) settings copies"

# Full backups are named base-<UTC stamp>.tar.age; with --target-time pick the newest before it.
pick_base() {
  local limit=""
  if [[ -n $TARGET_TIME ]]; then limit=$(date -u -d "$TARGET_TIME" +%Y%m%dT%H%M%SZ) || die "--target-time is not a date"; fi
  ls "$WORK/enc/base" | grep -E '^base-[0-9]{8}T[0-9]{6}Z\.tar\.age$' | sort | while read -r f; do
    [[ -z $limit || ${f:5:16} < "$limit" ]] && echo "$f"
  done | tail -1
}
BASE=$(pick_base)
[[ -n $BASE ]] || die "no full backup taken before ${TARGET_TIME:-now}"
say "full backup: $BASE"

tool "age -d -i /key /work/enc/base/$BASE | tar -x -C /work/base" || die "could not decrypt $BASE with this key"
# Change-log copies are compressed since 2 January 2027; gzip -f passes older, plain ones through as they are.
tool 'set -o pipefail; for f in /work/enc/wal/*.age; do n=$(basename "$f" .age); age -d -i /key "$f" | gzip -dcf >"/work/wal/$n"; done' || die "could not decrypt the change log"
tool 'for f in $(ls /work/enc/files/ 2>/dev/null | sort); do age -d -i /key "/work/enc/files/$f" | tar -x -C /work/files; done' || die "could not decrypt the file archives"
CONFIG=$(ls -t "$WORK/enc/config" | head -1)
tool "age -d -i /key /work/enc/config/$CONFIG | tar -x -C /work/config && chown -R $(id -u):$(id -g) /work/config && chmod -R u+rwX /work/config" || die "could not decrypt $CONFIG"
say "decrypted: $(ls "$WORK/wal" | wc -l) change log files, $(find "$WORK/files" -type f | wc -l) uploaded files, settings $CONFIG"

# ---------- 3. settings: only what is missing here ----------
for n in db_owner_password app_db_password backup_db_password field_key index_key session_key; do
  [[ -s $WORK/config/secrets/$n || -s secrets/$n ]] || die "the settings copy has no secrets/$n: without it the restored data cannot be used"
done
# As setup.sh: the folder is closed to others, the files are read by the containers' own users.
mkdir -p secrets && chmod 0700 secrets
for f in "$WORK"/config/secrets/*; do
  [[ -e $f ]] || continue
  n=$(basename "$f")
  if [[ -s secrets/$n ]]; then
    cmp -s "$f" "secrets/$n" || say "kept this computer's secrets/$n (differs from the backup copy: check it is intended)"
  else
    cp "$f" "secrets/$n"; chmod 0644 "secrets/$n"; say "put back secrets/$n"
  fi
done
for n in .env .env.app; do
  if [[ -f $WORK/config/$n && ! -f $n ]]; then cp "$WORK/config/$n" "$n"; chmod 0600 "$n"; say "put back $n"; fi
done
[[ -f $ENV_FILE ]] || die "no $ENV_FILE here and none in the settings copy"
REGISTRY_TAG_FILE=$ENV_FILE
PG_MINOR=$(envval PG_MINOR)
SECOND_DISK=$(envval SECOND_DISK)
FILES_DISK=$(envval FILES_DISK)
[[ -n $PG_MINOR && -n $SECOND_DISK && -n $FILES_DISK ]] || die "$ENV_FILE must set PG_MINOR, SECOND_DISK and FILES_DISK"
PG_IMAGE=postgres:16.$PG_MINOR
mkdir -p "$SECOND_DISK/wal" "$FILES_DISK/files"

# ---------- 4. database: unpack, replay the change log, promote ----------
docker volume create --label com.docker.compose.project=$PROJECT --label com.docker.compose.volume=db_data "${PROJECT}_db_data" >/dev/null
docker run --rm -v "$PROJECT"_db_data:/var/lib/postgresql/data -v "$WORK/base:/base:ro" "$PG_IMAGE" sh -ec '
  D=/var/lib/postgresql/data
  tar -xzf /base/base.tar.gz -C $D
  tar -xzf /base/pg_wal.tar.gz -C $D/pg_wal
  touch $D/recovery.signal
  chown -R postgres:postgres $D && chmod 700 $D'
# Timeline history files already on this computer's second disk (an earlier restore here) join the
# ones from the backup copy, so PostgreSQL picks a timeline number never used before: a reused one
# would clash with change-log files already archived and copied off-site.
hist=0
for h in "$SECOND_DISK"/wal/*.history; do
  [[ -f $h && ! -f $WORK/wal/$(basename "$h") ]] || continue
  cp "$h" "$WORK/wal/"; hist=$((hist + 1))
done
[[ $hist -eq 0 ]] || say "added $hist timeline history file(s) from this computer's second disk"
target_opts=(-c recovery_target_timeline=current)
[[ -z $TARGET_TIME ]] || target_opts+=(-c "recovery_target_time=$TARGET_TIME")
docker rm -f "$PROJECT-restore-db" >/dev/null 2>&1 || true
# Archiving stays on, to this computer's second disk as in normal running, so the new timeline's
# history file is kept and the backup service copies it off-site.
docker run -d --name "$PROJECT-restore-db" --network none -v "$PROJECT"_db_data:/var/lib/postgresql/data -v "$WORK/wal:/restore-wal:ro" \
  -v "$(realpath "$SECOND_DISK")/wal:/wal" "$PG_IMAGE" \
  postgres -c listen_addresses='' -c archive_mode=on -c "archive_command=test ! -f /wal/%f && cp %p /wal/%f" \
  -c "restore_command=cp /restore-wal/%f %p" \
  -c recovery_target_action=promote "${target_opts[@]}" >/dev/null
say "replaying the change log"
for i in $(seq 1 360); do
  if s=$(docker exec "$PROJECT-restore-db" psql -U postgres -d newwin -Atc "SELECT pg_is_in_recovery()" 2>/dev/null) && [[ $s == f ]]; then break; fi
  if [[ $(docker inspect -f '{{.State.Running}}' "$PROJECT-restore-db") != true ]]; then
    docker logs --tail 30 "$PROJECT-restore-db" >&2
    docker rm -f "$PROJECT-restore-db" >/dev/null
    die "the database stopped during recovery (log above)"
  fi
  [[ $i -lt 360 ]] || { docker logs --tail 30 "$PROJECT-restore-db" >&2; die "recovery did not finish in 30 minutes"; }
  sleep 5
done
docker logs "$PROJECT-restore-db" 2>&1 | grep -E "redo done|last completed transaction|selected new timeline|recovery stopping" | sed 's/^/[restore] postgres: /'
docker stop -t 60 "$PROJECT-restore-db" >/dev/null && docker rm "$PROJECT-restore-db" >/dev/null
say "database restored and promoted"

# ---------- 5. uploaded files ----------
before=$(find "$FILES_DISK/files" -type f | wc -l)
# Copied as root inside the backup image (the admin running this need not be root), never over a
# file already there. The API and worker run as uid 1000 (node) and must be able to add new uploads
# into the restored folders: same owner as setup.sh gives the files disk.
docker run --rm -u 0 --network none -v "$WORK/files:/src:ro" -v "$(realpath "$FILES_DISK/files"):/files" "$BACKUP_IMAGE" \
  sh -ec 'cp -a --update=none /src/. /files/ && chown -R 1000:1000 /files' \
  || die "could not copy the restored files to the files disk and give them to the CRM's user (uid 1000)"
say "uploaded files: $(find "$FILES_DISK/files" -type f | wc -l) on disk ($before before), owned by uid 1000"

# ---------- 6. start without the tunnel or the backup service ----------
dc up -d --no-deps --wait db pdf api worker proxy >/dev/null 2>"$WORK/up.err" || { cat "$WORK/up.err" >&2; die "the CRM did not start (above)"; }
say "CRM started (tunnel and backup service not started)"

# ---------- 7. reconciliation, health, counts ----------
set +e
recon=$(dc exec -T worker node dist/cli.js reconciliation 2>&1)
rc=$?
set -e
printf '%s\n' "$recon" | sed 's/^/[restore] reconciliation: /'
health=$(dc exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/healthz').then(async r=>{console.log(r.status, await r.text());process.exit(r.ok?0:1)},e=>{console.log(e.message);process.exit(1)})") || die "health check failed: $health"
say "health: $health"
dc exec -T db psql -U postgres -d newwin -Atc "SELECT 'customers', count(*) FROM customers UNION ALL SELECT 'loans', count(*) FROM loans UNION ALL SELECT 'payments', count(*) FROM payments UNION ALL SELECT 'loan_ledger', count(*) FROM loan_ledger UNION ALL SELECT 'files', count(*) FROM files UNION ALL SELECT 'audit_logs', count(*) FROM audit_logs" | sed 's/^/[restore] rows: /'
missing=0
while read -r k; do [[ -z $k || -f $FILES_DISK/files/$k ]] || missing=$((missing + 1)); done < <(dc exec -T db psql -U postgres -d newwin -Atc "SELECT storage_key FROM files WHERE deleted_at IS NULL")
say "file records without their file: $missing"
# A new upload must work after the restore: the API writes a probe in a restored folder and removes it.
probe=$(dc exec -T api sh -c 'd=$(find /files -mindepth 2 -type d | head -1); d=${d:-/files}; f="$d/.restore-probe-$$" && : >"$f" && rm "$f" && echo "writable: $d"' 2>&1) \
  || die "the CRM cannot write to the files disk after the restore: $probe"
say "files disk $probe"
[[ $rc -eq 0 ]] || die "reconciliation found differences (exit $rc): do not open for business; see the findings above"
[[ $missing -eq 0 ]] || die "$missing file records have no file"
say "RESTORE COMPLETE. Next: runbook step 9 (backup service) and step 10 (tunnel, once the old office is confirmed off)"

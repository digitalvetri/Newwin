# shellcheck shell=bash
# Shared functions for the backup service (§34.4). Sourced by backup-run and backup-loop.
#
# Layout on the second disk (mounted at /backup):
#   .newwin-second-disk   marker written once at set-up; without it nothing runs (§34.3)
#   wal/                  WAL segments copied there by PostgreSQL's archive_command (plain; the disk is LUKS-encrypted)
#   enc/wal/              each WAL segment compressed and encrypted with age
#   enc/base/             nightly pg_basebackup, encrypted
#   enc/files/            uploaded files added since the previous run, encrypted, hourly
#   enc/config/           Compose files, .env files and secrets, encrypted, when they change (each release)
#   state/                what has been uploaded, timestamps of the last good runs
# Everything under enc/ is copied to the off-site remote with `rclone copy --immutable`, never sync,
# so nothing deleted or changed in the office can delete or change the off-site copy.
set -euo pipefail

BACKUP_DIR=${BACKUP_DIR:-/backup}
FILES_DIR=${FILES_DIR:-/files}
CONFIG_DIR=${CONFIG_DIR:-/config}
MARKER="$BACKUP_DIR/.newwin-second-disk"
ENC="$BACKUP_DIR/enc"
STATE="$BACKUP_DIR/state"
APP_ENV=${APP_ENV:-development}
PGHOST=${PGHOST:-db}
PGPORT=${PGPORT:-5432}
PGDATABASE=${PGDATABASE:-newwin}
PGUSER=newwin_backup
export PGHOST PGPORT PGDATABASE PGUSER

# Alert thresholds (§34.4 "Alerts"). Minutes and hours are the spec's; the percentages are proposals.
WAL_MAX_MINUTES=${WAL_MAX_MINUTES:-15}
BASE_MAX_HOURS=${BASE_MAX_HOURS:-26}
DISK_MAX_USED_PCT=${DISK_MAX_USED_PCT:-85}
REMOTE_MIN_FREE_PCT=${REMOTE_MIN_FREE_PCT:-10}
# Retention on the second disk only (§34.4 proposals): change logs 14 days, nightly 35 days, monthly 12 months.
KEEP_WAL_DAYS=${KEEP_WAL_DAYS:-14}
KEEP_BASE_DAYS=${KEEP_BASE_DAYS:-35}
KEEP_MONTHLY=${KEEP_MONTHLY:-12}
# 1 = remove each plain 16 MB change-log file once its compressed, encrypted copy is written. Used on the
# rented server (decision 0025), whose one disk is shared with other sites.
DROP_PLAIN_WAL=${DROP_PLAIN_WAL:-0}

log() { # level message [extra-json]
  local x=${3:-}
  [[ -n $x ]] || x='{}'
  jq -cn --arg t "$(date -u +%FT%TZ)" --arg l "$1" --arg m "$2" --argjson x "$x" '{time:$t, level:$l, service:"backup", msg:$m} + $x' >&2
}

die() { log error "$1"; exit 1; }

# ---------- start-up checks (rule 6: what is fake must say so and never run in production) ----------

recipients_file() {
  local f=/tmp/age-recipients n=0
  : >"$f"
  for k in ${AGE_PUBLIC_KEYS//,/ }; do
    if [[ $k =~ ^age1[a-z0-9]{58}$ ]]; then echo "$k" >>"$f"; n=$((n + 1)); else
      [[ $APP_ENV == production ]] && die "AGE_PUBLIC_KEYS holds something that is not an age public key; refused in production"
      log warn "ignoring a value in AGE_PUBLIC_KEYS that is not an age public key"
    fi
  done
  [[ $n -ge 1 ]] || die "AGE_PUBLIC_KEYS has no age public key: backups cannot be encrypted, so none are made"
  [[ $APP_ENV == production && $n -lt 2 ]] && die "production needs the public keys of two named people (§34.4); found $n"
  echo "$f"
}

check_settings() {
  if [[ $APP_ENV == production ]]; then
    [[ ${BACKUP_REMOTE:-} == drive:* ]] || die "production backs up to the Google Shared Drive (BACKUP_REMOTE=drive:...); '${BACKUP_REMOTE:-}' refused"
    [[ ${HEARTBEAT_URL:-} == https://* ]] || die "production needs the outside monitor's HEARTBEAT_URL (https); refused"
    grep -q DUMMY /run/secrets/drive_service_account 2>/dev/null && die "the Drive service account secret is the DUMMY placeholder; refused in production"
  fi
  [[ -n ${BACKUP_REMOTE:-} ]] || die "BACKUP_REMOTE is not set"
  # Said once when the service starts (backup-loop), and on each step run by hand.
  if [[ ${BACKUP_REMOTE} != drive:* && -z ${BACKUP_LOOP_CHILD:-} ]]; then
    log warn "off-site copies go to a local folder, not Google Drive: a stand-in for rehearsals only" "$(jq -cn --arg r "$BACKUP_REMOTE" '{remote:$r, stand_in:true}')"
  fi
  return 0
}

# rclone reads the Drive remote from the environment: the service account file is a Compose secret.
export RCLONE_CONFIG_DRIVE_TYPE=drive
export RCLONE_CONFIG_DRIVE_SCOPE=drive
export RCLONE_CONFIG_DRIVE_SERVICE_ACCOUNT_FILE=/run/secrets/drive_service_account
export RCLONE_CONFIG_DRIVE_TEAM_DRIVE=${DRIVE_SHARED_DRIVE_ID:-}

pgpass() {
  local pw
  pw=$(tr -d '\n' </run/secrets/backup_db_password)
  printf '%s:%s:*:%s:%s\n' "$PGHOST" "$PGPORT" "$PGUSER" "$pw" >/tmp/.pgpass
  chmod 600 /tmp/.pgpass
  export PGPASSFILE=/tmp/.pgpass
}

# ---------- the second disk ----------

# A disk pulled out while running can still show its marker from memory: a small write flushed to
# the disk proves it is really there.
disk_present() {
  [[ -f $MARKER ]] || return 1
  mkdir -p "$STATE" 2>/dev/null || return 1
  dd if=/dev/zero of="$STATE/.probe" bs=4096 count=1 conv=fsync status=none 2>/dev/null
}

# Change-log files PostgreSQL has handed over, plain or already encrypted, older than this many minutes.
wal_names() { # minutes
  { find "$BACKUP_DIR/wal" -maxdepth 1 -type f -mmin +"$1" -printf '%f\n'
    find "$ENC/wal" -maxdepth 1 -type f -name '*.age' -mmin +"$1" -printf '%f\n' | sed 's/\.age$//'; } | sort -u
}

disk_ok() {
  if ! disk_present; then
    log error "second disk missing or not writable: $MARKER; nothing is written to the first disk" '{"alert":"second_disk_missing"}'
    return 1
  fi
  mkdir -p "$ENC/wal" "$ENC/base" "$ENC/files" "$ENC/config" "$STATE" "$BACKUP_DIR/tmp"
}

# ---------- encrypt and upload ----------

encrypt_to() { # dest; reads stdin
  local dest=$1
  age -R "$RECIPIENTS" -o "$dest.part" && mv "$dest.part" "$dest"
}

# upload <subdir> <file names relative to enc/subdir...>: copies only these, never deletes, never overwrites.
upload() {
  local sub=$1
  shift
  [[ $# -gt 0 ]] || return 0
  local list
  list=$(mktemp)
  printf '%s\n' "$@" >"$list"
  if rclone copy --immutable --files-from "$list" "$ENC/$sub" "$BACKUP_REMOTE/$sub" --retries 3 --low-level-retries 5 2>"$list.err"; then
    rm -f "$list" "$list.err"
    return 0
  fi
  log error "upload to the off-site copy failed" "$(jq -cn --arg s "$sub" --arg e "$(tail -c 800 "$list.err")" '{subdir:$s, error:$e, alert:"remote_failed"}')"
  rm -f "$list" "$list.err"
  return 1
}

# ---------- heartbeats to the outside monitor (§34.5) ----------

ping() { # url ok|fail message
  local url=$1 kind=$2 msg=$3
  [[ -n $url && $url != DUMMY* ]] || { log info "heartbeat not configured" "$(jq -cn --arg k "$kind" --arg m "$msg" '{heartbeat:$k, message:$m}')"; return 0; }
  local target=$url
  [[ $kind == fail ]] && target="$url/fail"
  if [[ $url == file://* ]]; then # rehearsal stand-in: a local file, labelled
    printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$kind" "$msg" >>"${url#file://}"
    return 0
  fi
  curl -fsS -m 10 --retry 3 --data-raw "$msg" "$target" >/dev/null || log error "heartbeat could not reach the outside monitor" "$(jq -cn --arg k "$kind" '{heartbeat:$k}')"
}

minutes_since() { # file → whole minutes since its mtime, or 999999 when missing
  [[ -e $1 ]] || { echo 999999; return; }
  echo $((($(date +%s) - $(stat -c %Y "$1")) / 60))
}

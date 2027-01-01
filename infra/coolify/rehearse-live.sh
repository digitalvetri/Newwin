#!/usr/bin/env bash
# Proves the live Coolify setup on this computer with DUMMY keys (decision 0025); CI runs it too.
# It uses its own project names and folders, so it never touches another copy of New Win.
#   infra/coolify/rehearse-live.sh [--keep]
# refusals -> start -> settings and first Admin -> real virus scan -> backup -> everything destroyed
# -> restore with one of the two keys into the same Coolify storage -> same counts, files and keys,
# and backups go on. The off-server copies are a local folder labelled DRIVE STAND-IN: this does not
# replace the restore test from the real Google Drive.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"
P=nwlive-rehearsal
W=$(mktemp -d "${TMPDIR:-/tmp}/nwlive.XXXXXX"); W=$(cd "$W" && pwd -P)
h() { printf '\n===== %s (%s UTC)\n' "$*" "$(date -u +%T)"; }
bad() { echo "REHEARSAL FAILED: $*" >&2; exit 1; }
# exclude_from_hc is a word only Coolify knows.
grep -v exclude_from_hc infra/coolify/docker-compose.live.yml >"$W/live.yml"
# The one stand-in: backups go to a local folder, not Google Drive, so the backup service here is not "production".
cat >"$W/standin.yml" <<Y
services:
  backup:
    environment: { APP_ENV: staging, BACKUP_REMOTE: /standin/DRIVE-STAND-IN, HEARTBEAT_URL: "file:///standin/HEARTBEAT-STAND-IN.log",
      REMOTE_MIN_FREE_PCT: "0", DISK_MAX_USED_PCT: "101" } # the free space of the computer that runs this is not the subject
    volumes: ["$W/standin:/standin"]
  # ClamAV is published for Intel/AMD only, like the server; a Mac runs it emulated.
  scan: { platform: linux/amd64 }
Y
mkdir -p "$W/standin"
DC=(docker compose -p "$P" --project-directory "$ROOT" -f "$W/live.yml" -f "$W/standin.yml")
quiet() { "$@" >"$W/quiet.log" 2>&1 || { tail -40 "$W/quiet.log" >&2; bad "a docker step (above)"; }; }
clean() {
  "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume ls -q --filter name="^${P}_live-" | xargs docker volume rm >/dev/null 2>&1 || true
}
finish() {
  clean
  docker run --rm -v "$W:/w" postgres:16.6 sh -c 'find /w -mindepth 1 -delete' >/dev/null 2>&1 || true
  rmdir "$W" 2>/dev/null || true
}
[[ ${1:-} == --keep ]] || trap finish EXIT
export AGE_PUBLIC_KEYS=x BACKUP_REMOTE=drive:dummy DRIVE_SHARED_DRIVE_ID=DUMMY HEARTBEAT_URL=https://monitor.invalid/DUMMY
DRIVE_SERVICE_ACCOUNT_B64=$(printf '{"type":"DUMMY","private_key":"DUMMY"}' | base64 | tr -d '\n'); export DRIVE_SERVICE_ACCOUNT_B64

clean # what an earlier --keep run left

h "1 images"
"${DC[@]}" build -q init backup worker api pdf proxy migrate console
B=$P-backup:latest
for n in 1 2; do docker run --rm "$B" age-keygen >"$W/key-$n" 2>/dev/null; done
K1=$(grep 'public key' "$W/key-1" | awk '{print $4}') K2=$(grep 'public key' "$W/key-2" | awk '{print $4}')

h "2 it does not start without backups"
refuse() { # what  VAR=value
  if out=$(env "$2" "${DC[@]}" run --rm --no-deps init 2>&1); then bad "started with $1"; fi
  echo "refused, $1: $(grep init-live <<<"$out" | tail -1)"
}
export AGE_PUBLIC_KEYS=$K1,$K2
refuse "one key" AGE_PUBLIC_KEYS="$K1"
refuse "the same key twice" AGE_PUBLIC_KEYS="$K1,$K1"
refuse "backups on this server only" BACKUP_REMOTE=/backup/x
refuse "no outside monitor" HEARTBEAT_URL=DUMMY
refuse "a broken Google account" DRIVE_SERVICE_ACCOUNT_B64=zzz
if env -u HEARTBEAT_URL "${DC[@]}" config -q 2>/dev/null; then bad "an empty value was accepted"; fi
echo "refused, a value that is not set"

h "3 start: the API refuses until the company's settings are confirmed"
# The whole file at once, as Coolify does it: the deploy must finish and leave the console running.
quiet "${DC[@]}" up -d --no-build
con() { "${DC[@]}" exec -T console node_modules/.bin/tsx src/cli.ts "$@"; }
for _ in $(seq 30); do "${DC[@]}" logs api 2>&1 | grep "unconfirmed settings" >/dev/null && break; sleep 2; done
"${DC[@]}" logs api 2>&1 | grep -o "Refusing to start in production with unconfirmed settings[^.]*" | sed -n 1p || bad "the API did not refuse"
Q() { "${DC[@]}" exec -T db psql -U postgres -d newwin -Atc "$1"; }
[[ $(Q "SELECT count(*) FROM users")$(Q "SELECT count(*) FROM customers")$(Q "SELECT count(*) FROM loans") == 000 ]] || bad "the live database is not empty"
echo "no users, customers or loans in the new database"
[[ $("${DC[@]}" ps --status running --services) == *console* ]] || bad "the console is not running"
echo "the deploy finished and the console is running"

h "4 settings, first Admin, papers (DUMMY answers)"
set_ok() { con setting set "$1" "$2" --by "DUMMY rehearsal" --reason "DUMMY rehearsal" --confirm; }
set_ok session_admin_idle_minutes 30
set_ok session_admin_absolute_hours 8
set_ok session_agent_absolute_hours 12
set_ok hierarchy_model '"organization > branch > center > group"'
set_ok duplicate_name_similarity 60
set_ok consent_notice_versions '{"loan_processing":"R-1","aadhaar_verification":"R-1","pan_verification":"R-1","credit_bureau":"R-1","location_capture":"R-1","demographics":"R-1","communications":"R-1","third_party_sharing":"R-1"}' >/dev/null
con create-admin --name "Rehearsal Admin" --phone 9000000099 | sed -n 1p # reads to the end: "head" would break the pipe
con templates | tail -1
healthy() {
  for _ in $(seq 90); do "${DC[@]}" exec -T proxy wget -qO- http://127.0.0.1/api/v1/healthz 2>/dev/null && echo && return; sleep 2; done
  "${DC[@]}" logs --tail 20 api >&2; bad "the site did not start"
}
healthy # by itself, without another deploy

h "5 secrets: kept on the next start, and the API cannot read the owner's"
sum() { "${DC[@]}" exec -T -u 0 backup sh -c 'cat /config/secrets/field_key /config/secrets/index_key /config/secrets/db_owner_password | sha256sum'; }
S1=$(sum); "${DC[@]}" run --rm --no-deps init | grep -c kept | sed 's/$/ secrets kept/'; [[ $(sum) == "$S1" ]] || bad "a secret changed"
"${DC[@]}" exec -T api sh -c 'ls /run/secrets; test ! -e /run/secrets/db_owner_password' || bad "the API sees the owner password"

h "6 real virus scan"
quiet "${DC[@]}" up -d --no-build --no-deps --wait --wait-timeout 600 scan
"${DC[@]}" exec -T scan grep -hE '^(ConcurrentDatabaseReload|TestDatabases) no' /etc/clamav/clamd.conf /etc/clamav/freshclam.conf
"${DC[@]}" exec -T worker node --input-type=module -e "
  import { ClamdScanner, MockScanner } from '/app/dist/scan.js';
  const s = new ClamdScanner('scan', 3310, 60000);
  const a = await s.scan(Buffer.from('DUMMY clean file')), b = await s.scan(Buffer.from(MockScanner.EICAR));
  console.log('clean file:', a.status, '| test virus:', b.status);
  process.exit(a.status === 'clean' && b.status === 'infected' ? 0 : 1)" || bad "scan"
# shellcheck disable=SC2046
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $("${DC[@]}" ps -q)

h "7 backup, then 500 rows and a file after it"
for _ in $(seq 60); do [[ -n $(ls "$W/standin/DRIVE-STAND-IN/base" 2>/dev/null) ]] && break; sleep 2; done
"${DC[@]}" exec -T backup backup-run base 2>&1 | grep -o '"msg":"full backup[^"]*"' || bad "no full backup"
Q "INSERT INTO audit_logs(action, entity_type, entity_id, reason) SELECT 'rehearsal.row','rehearsal',g::text,'DUMMY' FROM generate_series(1,500) g" >/dev/null
"${DC[@]}" exec -T api sh -c 'mkdir -p /files/re && echo "DUMMY upload" > /files/re/hearsal'
Q "SELECT pg_switch_wal()" >/dev/null; sleep 3
"${DC[@]}" exec -T backup sh -c 'backup-run files && backup-run wal && backup-run config' >/dev/null 2>&1 || bad "backup step"
"${DC[@]}" exec -T backup backup-run check || bad "backup checks (above)"
echo "backup checks pass"
[[ -z $("${DC[@]}" exec -T backup find /backup/wal -type f -mmin +3) ]] || bad "plain change-log files stay on the server"
grep -rlE "Rehearsal Admin|DUMMY upload" "$W/standin/DRIVE-STAND-IN" && bad "a copy is readable without a key"
echo "off-server copies: $(find "$W/standin/DRIVE-STAND-IN" -type f | wc -l) files, $(du -sk "$W/standin/DRIVE-STAND-IN" | cut -f1) KB, change log $(du -sk "$W/standin/DRIVE-STAND-IN/wal" | cut -f1) KB"
COUNT="SELECT (SELECT count(*) FROM users)||' user, '||(SELECT count(*) FROM settings WHERE is_confirmed)||' confirmed settings, '||(SELECT count(*) FROM document_templates)||' papers, '||(SELECT count(*) FROM audit_logs WHERE action='rehearsal.row')||' rows'"
BEFORE=$(Q "$COUNT"); echo "$BEFORE"; KEY=$(sum)

h "8 everything destroyed: containers, database, files, secrets"
quiet "${DC[@]}" down -v
[[ -z $(docker volume ls -q --filter name="^${P}_live-") ]] || bad "volumes are still there"

h "9 restore from the off-server copies with key 2 only, into the app's own storage"
if infra/coolify/restore-to-coolify.sh --app "$P" --source "$W/standin/DRIVE-STAND-IN" --identity "$W/key-2" 2>"$W/no.log"; then bad "restored without --old-site-stopped"; fi
echo "refused: $(tail -1 "$W/no.log")"
infra/coolify/restore-to-coolify.sh --app "$P" --old-site-stopped --source "$W/standin/DRIVE-STAND-IN" --identity "$W/key-2"
if infra/coolify/restore-to-coolify.sh --app "$P" --old-site-stopped --source "$W/standin/DRIVE-STAND-IN" --identity "$W/key-2" 2>"$W/no.log"; then bad "restored over a database"; fi
echo "refused: $(tail -1 "$W/no.log")"

h "10 deploy again: same data, files and keys, and backups go on"
quiet "${DC[@]}" up -d --no-build
healthy
AFTER=$(Q "$COUNT"); echo "before: $BEFORE"; echo "after:  $AFTER"
[[ $BEFORE == "$AFTER" ]] || bad "counts differ"
[[ $("${DC[@]}" exec -T api cat /files/re/hearsal) == "DUMMY upload" ]] || bad "the uploaded file is missing"
"${DC[@]}" exec -T api sh -c ': >/files/re/new && rm /files/re/new' || bad "no new file can be saved"
[[ $(sum) == "$KEY" ]] || bad "the encryption keys differ"
"${DC[@]}" exec -T worker node dist/cli.js reconciliation
Q "SELECT pg_switch_wal()" >/dev/null; sleep 3
"${DC[@]}" exec -T backup backup-run all 2>"$W/all.log" || { cat "$W/all.log"; bad "backup after the restore"; }
"${DC[@]}" exec -T backup backup-run check || bad "backup checks after the restore"
echo "uploaded file and keys are back; backups go on (timeline $(Q 'SELECT timeline_id FROM pg_control_checkpoint()'))"
h "REHEARSAL PASSED"

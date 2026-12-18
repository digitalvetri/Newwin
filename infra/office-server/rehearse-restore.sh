#!/usr/bin/env bash
# Backup and restore rehearsal on the LOCAL development stack only (§34.4 "rehearsed"): DUMMY age
# keys made for the run, off-site copies in a local folder labelled DRIVE STAND-IN. It proves the
# scripts; it does not replace the restore through Google Drive on a second computer.
#   infra/office-server/rehearse-restore.sh            (CI runs this on every change)
# Steps: fresh stack → backup service → full backup → 500 marked rows and a reversal-free payment
# history from the demo → change log shipped → database destroyed → restore with key 2 → counts
# and reconciliation compared → second destroy, files disk emptied → restore with key 1.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
D=$(cd "$HERE/../docker" && pwd)
cd "$D"
grep -q '^APP_ENV=development' app.dev.env || { echo "development stack only" >&2; exit 1; }
WORKDIR=$(mktemp -d)
trap 'rm -rf "$WORKDIR"' EXIT
show() { grep -v stand_in | cut -c1-200 || true; }
h() { printf '\n===== %s (%s UTC)\n' "$*" "$(date -u +%T)"; }
DCB="docker compose --env-file dev.env -f compose.yml -f compose.dev.yml --profile backup"
# Every profile, so a scan or other optional container started earlier is stopped too
DALL=(docker compose --env-file dev.env -f compose.yml -f compose.dev.yml --profile '*')
Q() { docker exec newwin-db-1 psql -U postgres -d newwin -Atc "$1"; }
# Rows that existed at the cutoff (the "before" snapshot). The restored CRM's worker posts today's
# interest demand as soon as it starts: new, correct ledger rows that are not part of the comparison.
COUNTS="SELECT 'customers', count(*)::text FROM customers UNION ALL SELECT 'loans', count(*)::text FROM loans
  UNION ALL SELECT 'payments', count(*)::text FROM payments UNION ALL SELECT 'loan_ledger', count(*)::text FROM loan_ledger WHERE posted_at <= 'CUTOFF'
  UNION ALL SELECT 'ledger debit-credit', coalesce(sum(debit) - sum(credit), 0)::text FROM loan_ledger WHERE posted_at <= 'CUTOFF'
  UNION ALL SELECT 'files', count(*)::text FROM files UNION ALL SELECT 'generated_documents', count(*)::text FROM generated_documents
  UNION ALL SELECT 'rehearsal rows', count(*)::text FROM audit_logs WHERE action LIKE 'rehearsal.%'"
counts() { Q "${COUNTS//CUTOFF/$1}"; }
# A difference stops the rehearsal: it never passes with counts that do not match (rule 8).
same() { # before after label
  diff "$1" "$2" || { echo "COUNTS DIFFER $3 (above): REHEARSAL FAILED" >&2; exit 1; }
  echo "COUNTS IDENTICAL $3 (timeline $(Q 'SELECT timeline_id FROM pg_control_checkpoint()'))"
}

h "DUMMY keys for this run (two named people in production)"
docker image inspect newwin-local/backup:dev >/dev/null 2>&1 || $DCB build backup
for n in 1 2; do docker run --rm newwin-local/backup:dev age-keygen >"$WORKDIR/DUMMY-key-$n" 2>/dev/null; done
AGE_PUBLIC_KEYS=$(grep -h "public key" "$WORKDIR"/DUMMY-key-* | awk '{print $4}' | paste -sd,)
export AGE_PUBLIC_KEYS HEARTBEAT_URL=file:///drive-standin/HEARTBEAT-STAND-IN.log
echo "public keys: $AGE_PUBLIC_KEYS"

h "R0 backup service on the running stack (second-disk marker written for the stand-in disk)"
# A clean stand-in: copies from an earlier run were encrypted to other DUMMY keys, and change-log
# files of an earlier database (dev-up after down -v) would share names with this one's.
$DCB stop backup >/dev/null 2>&1 || true
docker run --rm -v "$D/.dev:/d" alpine sh -c 'rm -rf /d/drive-standin/* /d/second-disk/enc /d/second-disk/state /d/second-disk/tmp /d/second-disk/wal/*'
echo "DUMMY marker: development stand-in for the second disk" >.dev/second-disk/.newwin-second-disk
$DCB up -d --no-build --wait backup
for _ in $(seq 60); do [[ -n $(ls .dev/drive-standin/DRIVE-STAND-IN/base 2>/dev/null) ]] && break; sleep 2; done
docker logs newwin-backup-1 2>&1 | show

h "R1 500 marked rows after the full backup; change log shipped"
Q "INSERT INTO audit_logs(action, entity_type, entity_id, reason) SELECT 'rehearsal.row', 'rehearsal', g::text, 'DUMMY restore rehearsal row' FROM generate_series(1, 500) g"
Q "SELECT pg_switch_wal()" >/dev/null
docker exec newwin-backup-1 backup-run wal 2>&1 | show
docker exec newwin-backup-1 backup-run files 2>&1 | show
docker exec newwin-backup-1 backup-run check && echo "backup checks pass"
CUT1=$(Q "SELECT now()")
counts "$CUT1" | tee "$WORKDIR/before"
docker exec newwin-worker-1 node dist/cli.js reconciliation
echo "DRIVE STAND-IN:"; (cd .dev/drive-standin/DRIVE-STAND-IN && find . -type f | sort)

restore() { # key-number
  (cd "$HERE/.." && COMPOSE_FILES="-f compose.yml -f compose.dev.yml" office-server/restore.sh \
    --source "$D/.dev/drive-standin/DRIVE-STAND-IN" --identity "$WORKDIR/DUMMY-key-$1" --env-file dev.env --old-office-stopped)
}

h "R2 destroy the database (compose down -v)"
"${DALL[@]}" down -v 2>&1 | grep -i volume || true
h "R3 restore with DUMMY key 2"
restore 2
counts "$CUT1" >"$WORKDIR/after1"
same "$WORKDIR/before" "$WORKDIR/after1" "after restore 1"

h "R4 backup on the restored system, 25 more rows, then destroy the database and empty the files disk"
$DCB up -d --no-build --wait backup
docker exec newwin-backup-1 backup-run base 2>&1 | show
Q "INSERT INTO audit_logs(action, entity_type, entity_id, reason) SELECT 'rehearsal.after-restore', 'rehearsal', g::text, 'DUMMY' FROM generate_series(1, 25) g"
Q "SELECT pg_switch_wal()" >/dev/null
docker exec newwin-backup-1 backup-run wal 2>&1 | show
CUT2=$(Q "SELECT now()")
counts "$CUT2" >"$WORKDIR/before2"
"${DALL[@]}" down -v 2>&1 | grep -i volume || true
docker run --rm -v "$D/.dev/files-disk:/f" alpine sh -c 'rm -rf /f/files/* /f/files/.[!.]*' 2>/dev/null || find .dev/files-disk/files -mindepth 1 -delete
echo "files on the files disk: $(find .dev/files-disk/files -type f | wc -l)"

h "R5 restore with DUMMY key 1"
restore 1
counts "$CUT2" >"$WORKDIR/after2"
same "$WORKDIR/before2" "$WORKDIR/after2" "after restore 2"
cat "$WORKDIR/after2"
$DCB up -d --no-build --wait backup
h "REHEARSAL PASSED"

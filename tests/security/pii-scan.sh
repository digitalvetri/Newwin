#!/usr/bin/env bash
# Slice 3 gate (Appendix C): "A search of the database and logs shows no 12-digit Aadhaar number or
# plain PAN." Dumps the local Compose database as plain SQL and collects every container log, then
# counts:
#   - 12-digit numbers that pass the Aadhaar Verhoeff checksum (spaced 4-4-4 or run together)
#   - PAN-shaped values (AAAAA9999A)
# Exit code 1 if either count is above zero. Run after the API tests and the 360 px registration.
set -euo pipefail
cd "$(dirname "$0")/../.."
C="docker compose --env-file infra/docker/dev.env -f infra/docker/compose.yml -f infra/docker/compose.dev.yml"
out=$(mktemp -d)
$C exec -T db pg_dump -U postgres --data-only --inserts newwin > "$out/db.sql"
for s in $($C ps --all --format '{{.Service}}'); do $C logs --no-color "$s" > "$out/log-$s.txt" 2>&1 || true; done
echo "searched: $(wc -c < "$out/db.sql") bytes of database dump, $(cat "$out"/log-*.txt | wc -c) bytes of logs from $(ls "$out"/log-*.txt | wc -l) services"
python3 - "$out" <<'PY'
import glob, re, sys
D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
     [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]]
P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],
     [4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]]
def verhoeff(n):
    c = 0
    for i, d in enumerate(reversed(n)): c = D[c][P[i % 8][int(d)]]
    return c == 0
aad = re.compile(r'(?<![\d])([2-9]\d{3})[ -]?(\d{4})[ -]?(\d{4})(?![\d])')
pan = re.compile(r'(?<![A-Za-z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Za-z0-9])')
# Self-check: the patterns must find planted values, or a zero below would mean nothing.
probe = 'x 2345 6789 0124 y 234567890124 z ABCDE1234F'
assert sum(verhoeff(''.join(m.groups())) for m in aad.finditer(probe)) == 2 and pan.findall(probe) == ['ABCDE1234F'], 'detector self-check failed'
print('detector self-check: finds planted 4-4-4 and 12-digit Aadhaar numbers and a PAN')
total_a = total_p = 0
for f in sorted(glob.glob(sys.argv[1] + '/*')):
    text = open(f, errors='replace').read()
    a = [m for m in aad.finditer(text) if verhoeff(''.join(m.groups()))]
    # The stored display form XXXXX1234X has PAN's shape but cannot be a PAN: the 4th letter of a
    # real PAN is the holder type (P, C, H, F, A, T, B, L, J, G), never X. Counted separately.
    found = pan.findall(text)
    masked = [x for x in found if x.startswith('XXXXX') and x.endswith('X')]
    p = [x for x in found if x not in masked]
    total_a += len(a); total_p += len(p)
    print(f"{f.split('/')[-1]:<22} aadhaar_like={len(a)} pan_like={len(p)} masked_pan_display={len(masked)}")
print(f"TOTAL aadhaar_like={total_a} pan_like={total_p}")
sys.exit(1 if total_a or total_p else 0)
PY

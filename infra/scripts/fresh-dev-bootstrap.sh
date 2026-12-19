#!/usr/bin/env bash
# Bootstraps a freshly migrated dev DB with ONE admin, ONE branch, ONE center and ONE field agent.
# No DUMMY anywhere. Safe to re-run — exits cleanly if things already exist.
#
# Usage:  bash infra/scripts/fresh-dev-bootstrap.sh
# After:  sign in at http://localhost:8090
#          Admin        → 9000000000 / Welcome@2026
#          Field agent  → 9000000001 / Welcome@2026

set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "==> applying bootstrap SQL"
# Stream the SQL file directly via stdin; avoids docker cp path translation on Windows/MSYS.
docker exec -i newwin-db-1 psql -U postgres -d newwin < "$SCRIPT_DIR/fresh-dev-bootstrap.sql"

echo
echo "==> loading document templates (needed admin to exist first)"
docker restart newwin-migrate-1 > /dev/null
until docker ps -a --filter name=newwin-migrate-1 --format '{{.Status}}' | grep -q Exited; do sleep 2; done
docker logs newwin-migrate-1 --tail 3

echo
echo "===================================================================="
echo " Fresh dev data ready."
echo
echo " Sign in at http://localhost:8090"
echo "   Admin        → 9000000000 / Welcome@2026"
echo "   Field agent  → 9000000001 / Welcome@2026"
echo
echo " Branch: BR-01 Coimbatore Branch"
echo " Center: C-01 Ganapathy Center (Monday 10:00)"
echo " Agent AG-01 assigned to Center C-01"
echo "===================================================================="

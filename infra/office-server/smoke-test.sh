#!/usr/bin/env bash
# Smoke test after a release or restore (§34.2 step 5). Checks every service from inside, the API
# health address through the proxy, the PDF renderer, reconciliation, and the backup check.
# Logging in and opening one page per module is done by a person (docs/runbooks/release.md).
set -uo pipefail
cd "$(dirname "$0")/../docker"
ENVF=${ENV_FILE:-.env}
COMPOSE=${COMPOSE_FILES:--f compose.yml}
dc() { docker compose --env-file "$ENVF" $COMPOSE "$@"; }
fail=0
ok() { printf '[smoke] ok    %s\n' "$*"; }
bad() { printf '[smoke] FAIL  %s\n' "$*"; fail=1; }

for s in db api worker pdf proxy; do
  st=$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q "$s" 2>/dev/null)" 2>/dev/null)
  [[ $st == healthy ]] && ok "$s healthy" || bad "$s is '${st:-not running}'"
done
out=$(dc exec -T proxy wget -qO- http://127.0.0.1/api/v1/healthz 2>&1) && ok "proxy → API health: $out" || bad "proxy → API health: $out"
out=$(dc exec -T proxy wget -qO- http://127.0.0.1/login 2>&1 | grep -c '<div id="root"') && ok "web app page served" || bad "web app page not served"
out=$(dc exec -T api node -e "fetch('http://pdf:3100/healthz').then(r=>{console.log(r.status);process.exit(r.ok?0:1)},e=>{console.log(e.message);process.exit(1)})" 2>&1) && ok "PDF renderer answers ($out)" || bad "PDF renderer: $out"
out=$(dc exec -T worker node dist/cli.js reconciliation 2>&1); rc=$?
[[ $rc -eq 0 ]] && ok "reconciliation clean: $(head -1 <<<"$out")" || bad "reconciliation (exit $rc): $out"
if [[ -n $(dc ps -q backup 2>/dev/null) ]]; then
  out=$(dc exec -T backup backup-run check 2>/dev/null) && ok "backup checks pass" || bad "backup: $out"
else
  printf '[smoke] note  backup service not running here\n'
fi
[[ $fail -eq 0 ]] && echo "[smoke] PASSED" || echo "[smoke] FAILED"
exit $fail

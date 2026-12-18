#!/usr/bin/env bash
# Installs a released version on the office computer (§34.2 step 4 to 6), outside collection hours:
#   sudo infra/office-server/release.sh v1.2.0       new version
#   sudo infra/office-server/release.sh --rollback   back to the version before the last release
# Steps: refuse during the hours set in RELEASE_BLOCKED_HOURS; check the backups are healthy and take
# a fresh full backup; pull the images by tag; run the migration; restart; smoke test. If the smoke
# test fails, the previous version is started again (migrations keep the older version working).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE/../docker"
say() { printf '[release] %s\n' "$*"; }
die() { printf '[release] STOPPED: %s\n' "$*" >&2; exit 1; }
dc() { docker compose --env-file .env -f compose.yml "$@"; }
envval() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
settag() { sed -i "s/^TAG=.*/TAG=$1/" .env; }

[[ -f .env ]] || die "infra/docker/.env not found"
CURRENT=$(envval TAG)
if [[ ${1:-} == --rollback ]]; then
  [[ -f .release-previous ]] || die "no previous version recorded"
  NEW=$(cat .release-previous)
  say "rolling back from $CURRENT to $NEW"
else
  NEW=${1:-}
  [[ $NEW =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "give a release tag like v1.2.0 (never latest)"
fi

# Collection hours (IST), e.g. 07-19; the company sets them (§34.2 "outside collection hours").
blocked=${RELEASE_BLOCKED_HOURS:-$(envval RELEASE_BLOCKED_HOURS || true)}
if [[ -n $blocked && ${FORCE_DURING_HOURS:-} != yes ]]; then
  h=$(TZ=Asia/Kolkata date +%H); from=${blocked%-*}; to=${blocked#*-}
  if ((10#$h >= 10#$from && 10#$h < 10#$to)); then die "it is collection time (${blocked} IST)"; fi
fi

say "1/6 backups: health check and a fresh full backup"
dc exec -T backup backup-run check || die "the backup check reports problems (above): fix them before releasing"
dc exec -T backup backup-run base || die "the fresh full backup failed"

say "2/6 pulling images $NEW"
TAG=$NEW dc --profile release pull --quiet api worker pdf proxy backup migrate || die "could not pull $NEW (registry login? docs/runbooks/release.md)"

echo "$CURRENT" > .release-previous
settag "$NEW"
say "3/6 migration"
if [[ ${1:-} != --rollback ]]; then
  dc --profile release run --rm migrate migrate || { settag "$CURRENT"; die "migration failed; still on $CURRENT"; }
fi

say "4/6 restarting on $NEW"
dc up -d --wait --remove-orphans api worker pdf proxy backup tunnel || say "services did not all become healthy"

say "5/6 smoke test"
if "$HERE/smoke-test.sh"; then
  say "6/6 done: $NEW is live (previous: $CURRENT). Now log in once and open one page per module (runbook)."
  exit 0
fi
say "smoke test FAILED: starting $CURRENT again"
settag "$CURRENT"
echo "$NEW" > .release-failed
dc up -d --wait --remove-orphans api worker pdf proxy backup tunnel || true
"$HERE/smoke-test.sh" || die "the previous version also fails the smoke test: follow docs/runbooks/incident.md"
die "$NEW failed; $CURRENT is running again"

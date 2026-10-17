#!/usr/bin/env bash
# evsiu — restore the app's state file (progress ledger, profiles, invites, audit, 2FA) from a nightly backup on tank.
#   ./ledger-restore.sh --list            the backups, newest first, each integrity-checked
#   ./ledger-restore.sh [latest|FILE]     stop the app, verify + install the backup (the current file is kept as
#                                         evsiu-state.db.before-restore-<time>), start the app, wait for healthy
# The work is done by `evsiu-setup ledger-restore` (setup/src/ledger.ts) in the setup container, which mounts
# ${BACKUPS}/evsiu-cinema read-only at /backups and appdata at /appdata.
set -euo pipefail
cd "$(dirname "$0")"
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}
setup() { docker compose --profile setup run --rm -T setup "$@"; }

if [ "${1:-}" = "--list" ]; then
  setup ledger-restore --list
  exit 0
fi
FROM=${1:-latest}
setup ledger-restore --from "$FROM"           # verify only (no --yes): refuses a bad backup before anything stops
docker compose stop evsiu-cinema
if ! setup ledger-restore --from "$FROM" --yes; then
  echo "restore failed — starting the app on its current file"
  docker compose start evsiu-cinema
  exit 1
fi
docker compose start evsiu-cinema
waited=0
while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
  s=$(docker inspect --format '{{.State.Health.Status}}' evsiu-cinema 2>/dev/null || echo missing)
  if [ "$s" = healthy ]; then echo "evsiu-cinema is healthy on the restored file"; exit 0; fi
  sleep 5
  waited=$((waited + 5))
done
echo "evsiu-cinema did not become healthy in ${HEALTH_TIMEOUT}s: docker compose logs --tail 100 evsiu-cinema"
exit 1

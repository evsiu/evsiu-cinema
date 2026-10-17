#!/usr/bin/env bash
# evsiu — run `evsiu-setup seed` BEFORE the first `docker compose …`: compose.yml refuses to interpolate while the
# generated secrets are still empty (that guard is deliberate), so seed runs in a plain `docker run` instead.
# Fills empty secrets in .env (mode 600), derives rclone's obscured password, pre-writes qBittorrent.conf.
#   ./seed.sh [--dry-run]
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DRY_RUN=0
for a in "$@"; do
  case $a in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) echo "usage: $0 [--dry-run]   (run in deploy/ inside the media CT, after creating .env)"; exit 0 ;;
    *) echo "unknown option $a" >&2; exit 1 ;;
  esac
done
[ -f "$HERE/.env" ] || { echo "no $HERE/.env — cp .env.example .env first" >&2; exit 1; }
val() { grep -E "^$1=" "$HERE/.env" | head -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^"//; s/"$//'; }
NODE_TAG=$(val NODE_TAG); NODE_TAG=${NODE_TAG:-22.22.0-alpine}
APPDATA=$(val APPDATA); APPDATA=${APPDATA:-/srv/appdata}
cmd=(docker run --rm -v "$HERE:/work" -v "$APPDATA:/appdata" -e EVSIU_ENV=/work/.env -e EVSIU_APPDATA=/appdata
     "node:$NODE_TAG" node /work/setup/dist/cli.js seed)
if [ "$DRY_RUN" = 1 ]; then printf '[dry-run] %s\n' "${cmd[*]}"; else "${cmd[@]}"; fi

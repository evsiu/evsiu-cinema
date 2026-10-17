#!/usr/bin/env bash
# evsiu — verify every pinned image tag in .env exists in its registry (docker manifest inspect: no pull, no disk).
# The tags were taken from upstream git tags on 2026-10-17 in a sandbox that could not reach Docker Hub / GHCR;
# a few registry tag formats (v-prefix or not) were inferred from the projects' release workflows. Run this first.
#   ./check-tags.sh [--dry-run] [--env .env]
set -euo pipefail
DRY_RUN=0
ENV_FILE=$(dirname "$0")/.env
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY_RUN=1 ;;
    --env) ENV_FILE=$2; shift ;;
    -h|--help) echo "usage: $0 [--dry-run] [--env FILE]   (--dry-run lists the image references only)"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 1 ;;
  esac
  shift
done
[ -f "$ENV_FILE" ] || ENV_FILE=$(dirname "$0")/.env.example

val() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^"//; s/"$//'; }

images=(
  "qmcgaw/gluetun:$(val GLUETUN_TAG)"
  "lscr.io/linuxserver/qbittorrent:$(val QBITTORRENT_TAG)"
  "nzbdav/nzbdav:$(val NZBDAV_TAG)"
  "rclone/rclone:$(val RCLONE_TAG)"
  "jellyfin/jellyfin:$(val JELLYFIN_TAG)"
  "ghcr.io/seerr-team/seerr:$(val SEERR_TAG)"
  "lscr.io/linuxserver/radarr:$(val RADARR_TAG)"
  "lscr.io/linuxserver/sonarr:$(val SONARR_TAG)"
  "lscr.io/linuxserver/prowlarr:$(val PROWLARR_TAG)"
  "lscr.io/linuxserver/bazarr:$(val BAZARR_TAG)"
  "sportarr/sportarr:$(val SPORTARR_TAG)"
  "ghcr.io/flaresolverr/flaresolverr:$(val FLARESOLVERR_TAG)"
  "ghcr.io/recyclarr/recyclarr:$(val RECYCLARR_TAG)"
  "ghcr.io/cleanuparr/cleanuparr:$(val CLEANUPARR_TAG)"
  "ghcr.io/maintainerr/maintainerr:$(val MAINTAINERR_TAG)"
  "ghcr.io/kineticman/fastchannels:$(val FASTCHANNELS_TAG)"
  "node:$(val NODE_TAG)"
)
missing=0
for img in "${images[@]}"; do
  if [ "$DRY_RUN" = 1 ]; then echo "    $img"; continue; fi
  if docker manifest inspect "$img" >/dev/null 2>&1; then
    echo "    ok       $img"
  else
    echo "    MISSING  $img   (try the tag with/without a leading v; update .env)"
    missing=$((missing + 1))
  fi
done
[ "$missing" -eq 0 ] || { echo "$missing tag(s) not found"; exit 1; }

#!/usr/bin/env bash
# evsiu — verify every pinned image tag in .env exists in its registry (docker manifest inspect: no pull, no disk).
# The tags were taken from upstream git tags on 2026-10-17 in a sandbox that could not reach Docker Hub / GHCR;
# a few registry tag formats (v-prefix or not) were inferred from the projects' release workflows. Run this first.
#   ./check-tags.sh [--dry-run] [--env .env] [--skip-app]   (CI runs it with --skip-app: the app image is private)
set -euo pipefail
DRY_RUN=0
SKIP_APP=0
ENV_FILE=$(dirname "$0")/.env
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY_RUN=1 ;;
    --env) ENV_FILE=$2; shift ;;
    --skip-app) SKIP_APP=1 ;;
    -h|--help) echo "usage: $0 [--dry-run] [--env FILE]   (--dry-run lists the image references only)"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 1 ;;
  esac
  shift
done
[ -f "$ENV_FILE" ] || ENV_FILE=$(dirname "$0")/.env.example

val() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^"//; s/"$//'; }
# KEY with a default when .env leaves it empty (image names that can be overridden)
vald() { local v; v=$(val "$1"); echo "${v:-$2}"; }

images=(
  "qmcgaw/gluetun:$(val GLUETUN_TAG)"
  "lscr.io/linuxserver/qbittorrent:$(val QBITTORRENT_TAG)"
  "$(vald NZBDAV_IMAGE nzbdav/nzbdav):$(val NZBDAV_TAG)"          # also ghcr.io/nzbdav-dev/nzbdav (same release job)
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
  "docker:$(val DOCKER_CLI_TAG)"
  "crazymax/diun:$(val DIUN_TAG)"
  "ghcr.io/sigstore/cosign/cosign:v2.4.1"   # the home updater's signature check (deploy/home COSIGN_TAG default)
)
# the app image CI publishes (private: needs `docker login ghcr.io` first, RUNBOOK §5)
[ "$SKIP_APP" = 1 ] || images+=("$(vald EVSIU_IMAGE ghcr.io/evsiu/evsiu-cinema:main)")
# AltMount: evsiu's build is published by this repo's CI next to the app (private like it: deploy/altmount, built there and
# on any install without a key), so it is checked with the app; an upstream image named in .env is always checked
am="$(vald ALTMOUNT_IMAGE ghcr.io/evsiu/evsiu-cinema-altmount):$(val ALTMOUNT_TAG)"
case $am in ghcr.io/evsiu/*) [ "$SKIP_APP" = 1 ] || images+=("$am") ;; *) images+=("$am") ;; esac
rc="$(vald EVSIU_RCLONE_IMAGE ghcr.io/evsiu/evsiu-cinema-rclone):$(val EVSIU_RCLONE_TAG)"   # the same arrangement (deploy/rclone)
case $rc in ghcr.io/evsiu/*) [ "$SKIP_APP" = 1 ] || images+=("$rc") ;; *) images+=("$rc") ;; esac
missing=0
unsure=0
# one lookup: 0 = there, 1 = the registry says it doesn't exist, 2 = no clear answer (rate limit, timeout, refused)
lookup() {
  local out
  if out=$(docker manifest inspect "$1" 2>&1 >/dev/null); then return 0; fi
  last_err=$(printf '%s' "$out" | tail -1 | cut -c1-160)
  case $out in *"no such manifest"*|*"manifest unknown"*|*"MANIFEST_UNKNOWN"*|*"NAME_UNKNOWN"*) return 1 ;; esac
  return 2
}
for img in "${images[@]}"; do
  if [ "$DRY_RUN" = 1 ]; then echo "    $img"; continue; fi
  # lscr.io is a redirect service in front of ghcr.io/linuxserver and refuses lookups now and then (13 Dec: a different
  # 1-4 linuxserver tags "missing" on each run while ghcr.io had them all): ask ghcr.io directly. ghcr.io itself also
  # turns anonymous lookups away in bursts (15 Dec: a different 1-4 linuxserver tags each run, all there). So only the
  # registry's own "doesn't exist", seen twice, counts as missing; anything else is tried again with a growing wait.
  look=$img; case $img in lscr.io/linuxserver/*) look=ghcr.io/${img#lscr.io/} ;; esac
  res=2 notfound=0 last_err=
  for wait in 0 3 6 12 24; do
    sleep "$wait"
    lookup "$look" && { res=0; break; } || res=$?
    if [ "$res" = 1 ]; then notfound=$((notfound + 1)); [ "$notfound" -ge 2 ] && break; fi
  done
  case $res in
    0) echo "    ok       $img" ;;
    1) echo "    MISSING  $img   (try the tag with/without a leading v; update .env)"; missing=$((missing + 1)) ;;
    *) echo "    UNSURE   $img   (no answer after 5 tries: $last_err)"; unsure=$((unsure + 1)) ;;
  esac
done
[ "$unsure" -eq 0 ] || echo "::warning::$unsure image tag(s) couldn't be checked (registry busy): not counted as missing"
[ "$missing" -eq 0 ] || { echo "$missing tag(s) not found"; exit 1; }

#!/usr/bin/env bash
# Puts the TV apps of the newest release on this server, where the installed apps find them as an update: Fire TV / Google TV,
# the Zidoo's build and evsiu Home. (Friends' installs do this by themselves: apk-fetch in deploy/home/compose.yml.)
# Installed apps start offering the update right away, so run it only when Edison has said yes to this release.
#
#   sudo ./apk-publish.sh            show what the release has and what is here now; changes nothing
#   sudo ./apk-publish.sh --go       fetch (checksums verified, the last good app stays until its successor is there), then show
#   APK_RELEASE_TAGS=v0.18.8 sudo -E ./apk-publish.sh --go      a certain release instead of the newest
set -euo pipefail
cd "$(dirname "$0")"
APK_DIR="${APK_DIR:-/mnt/apps/appdata/evsiu-cinema/apk}"
APP="${APP:-http://127.0.0.1:8095}"
TAG="${APK_RELEASE_TAGS:-latest}"
REPO="${GITHUB_RELEASE_REPO:-evsiu/evsiu-cinema}"
NODE_TAG="$(sed -n 's/^NODE_TAG=//p' ../.env.example)"
[ -d "$APK_DIR" ] || { echo "no folder $APK_DIR"; exit 1; }

served() {
  local e
  for e in standard gecko home; do
    printf '  %-9s ' "$e"
    curl -fsS -m 60 "$APP/api/app/android/latest?engine=$e" 2>/dev/null | grep -oE '"version(Code|Name)":("[^"]*"|[0-9]+)' | tr '\n' ' ' || printf 'nothing (HTTP error or no build)'
    echo
  done
}

echo "Served now:"; served
if [ "${1:-}" != --go ]; then
  path="releases/tags/$TAG"; [ "$TAG" = latest ] && path=releases/latest
  echo "In the release ($TAG):"
  curl -fsS -m 30 ${GITHUB_RELEASE_TOKEN:+-H "Authorization: Bearer $GITHUB_RELEASE_TOKEN"} "https://api.github.com/repos/$REPO/$path" | grep -oE '"name": *"[^"]*\.apk"' | sed -E 's/.*"([^"]+)"$/  \1/'
  echo "Nothing changed. Run with --go to publish."
  exit 0
fi

docker run --rm --name evsiu-apk-publish --user "$(stat -c %u:%g "$APK_DIR")" --memory 256m \
  -e GITHUB_RELEASE_REPO="$REPO" -e APK_RELEASE_TAGS="$TAG" -e APK_ANONYMOUS=on -e GITHUB_RELEASE_TOKEN -e APK_DIR=/apk \
  -v "$(cd ../setup && pwd):/work/setup:ro" -v "$APK_DIR:/apk" -w /work \
  "node:$NODE_TAG" node /work/setup/dist/cli.js fetch-apk
echo "Served after:"; served

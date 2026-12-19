#!/usr/bin/env bash
# A friend's key that the app image IS shared with, for real: the newest release's real signed image on ghcr.io, pulled
# and signature-checked by the updater's own verify, run the way a friend's install runs it (as root in the docker:cli
# container, the login in the checkout's mode-700 .docker folder, cosign started through the host's Docker).
#   GITHUB_TOKEN=<a key that can read the image> tests/updates-e2e/keyed-verify.sh [UPDATER_SH]
# UPDATER_SH (default: this checkout's) is the script whose verify is checked; OLD=1 expects it to FAIL (a released
# updater with the cosign permission bug, fixed in #336), so the check is shown to catch it.
set -euo pipefail
SRC=$(cd "$(dirname "$0")/../.." && pwd)
: "${GITHUB_TOKEN:?a key that can read ghcr.io/evsiu/evsiu-cinema}"
SH=${1:-$SRC/deploy/home/updater.sh}
CLI=$(grep -E '^DOCKER_CLI_TAG=' "$SRC/deploy/.env.example" | cut -d= -f2 | sed 's/[[:space:]].*//')
TAG=$(git -C "$SRC" tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1)
W=$(mktemp -d /tmp/evsiu-kv.XXXXXX)
mkdir -p "$W/deploy/home"
cp "$SH" "$W/deploy/home/updater.sh"
echo "release $TAG, updater $SH, docker:$CLI"
set +e
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$W:$W" -w "$W/deploy/home" \
  -e GITHUB_TOKEN -e EVSIU_BUNDLE="$W" -e STATUS_DIR=/tmp/status -e TAG="$TAG" "docker:$CLI" sh -c '
    set -e
    printf %s "$GITHUB_TOKEN" | docker login ghcr.io -u token --password-stdin > /dev/null
    docker pull -q "ghcr.io/evsiu/evsiu-cinema:${TAG#v}" > /dev/null
    ref=$(docker image inspect --format "{{range .RepoDigests}}{{println .}}{{end}}" "ghcr.io/evsiu/evsiu-cinema:${TAG#v}" | grep "^ghcr.io/evsiu/evsiu-cinema@sha256:" | head -1)
    echo "checking $ref"
    sh updater.sh verify "$ref"'
rc=$?
set -e
echo "verify exit: $rc"
# the login folder belongs to root (made in the container): remove it from a container too
docker run --rm -v "$W:$W" "docker:$CLI" rm -rf "$W/deploy/home/.docker" > /dev/null 2>&1 || true
rm -rf "$W" 2>/dev/null || true
if [ -n "${OLD:-}" ]; then
  [ "$rc" != 0 ] && echo "✓ the old updater's keyed signature check fails, as reported (16 Dec)" || { echo "✗ the old updater passed: this check no longer shows the bug"; exit 1; }
else
  [ "$rc" = 0 ] && echo "✓ keyed signature check of the real $TAG image passes" || { echo "✗ keyed signature check failed (exit $rc)"; exit 1; }
fi

#!/bin/sh
# evsiu Media automatic updates (the "updater" container; POSIX sh, also runs on the host for `verify`).
#
# Only tagged releases (GitHub "latest release", never a branch or a commit) are installed, and only when the app
# image carries a valid Sigstore signature made by this repo's docker.yml workflow for a v* tag. Then:
#   bundle → the release tag (git), app → the image digest (pinned in .env), every other service → the versions that
#   release lists (deploy/.env.example *_TAG / *_IMAGE), stack recreated, app and services must turn healthy in 3 min,
#   else everything goes back to the previous tag, digest and service versions by itself. Your .env and data folder
#   are never touched except EVSIU_IMAGE / EVSIU_VERSION and the *_TAG / *_IMAGE lines (KEEP_TAGS=KEY,KEY in .env
#   keeps your own value for those keys).
#   updater.sh             loop: check every UPDATE_EVERY_H hours, install at UPDATE_HOUR (local time)
#   updater.sh now         check and install right away
#   updater.sh rollback    back to the version before the last update
#   updater.sh verify REF  exit 0 if REF (repo@sha256:…) is signed by the release workflow
# Off: Settings > Setup > Automatic updates (writes $STATUS_DIR/auto), or AUTO_UPDATE=off in .env.
set -eu

REPO=${GITHUB_RELEASE_REPO:-evsiu/evsiu-cinema}
IMAGE=ghcr.io/$REPO
STATUS_DIR=${STATUS_DIR:-/status}
COSIGN=${COSIGN_TAG:-v2.4.1}
EVERY_H=${UPDATE_EVERY_H:-6}
HOUR=${UPDATE_HOUR:-4}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}
SKIP_SETUP=qbittorrent,sportarr,bazarr,cleanuparr,maintainerr
ENVF=.env

# a private repository: the GitHub key from .env (GITHUB_TOKEN) signs the release check, git and the registry; a public one needs none
TOKEN=${GITHUB_TOKEN:-}
gh_git() {
  if [ -n "$TOKEN" ]; then git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$TOKEN" | base64 | tr -d '\n')" "$@"
  else git "$@"; fi
}
# the login lives in the checkout (same path on the host and in this container), so cosign, started through the host's
# Docker, can read it too. Ignored by git, mode 700.
if [ -n "$TOKEN" ]; then
  export DOCKER_CONFIG="${EVSIU_BUNDLE:-$(cd ../.. && pwd)}/deploy/home/.docker"
  mkdir -p "$DOCKER_CONFIG" && chmod 700 "$DOCKER_CONFIG"
fi
registry_login() { [ -z "$TOKEN" ] || printf '%s' "$TOKEN" | docker login ghcr.io -u token --password-stdin > /dev/null 2>&1 || true; }

log() { echo "$(date '+%Y-%m-%d %H:%M') $*"; }
envget() { grep -E "^$1=" "$ENVF" 2>/dev/null | tail -1 | cut -d= -f2- || true; }
envset() {
  if grep -qE "^$1=" "$ENVF"; then sed -i "s|^$1=.*$|$1=$2|" "$ENVF"; else echo "$1=$2" >> "$ENVF"; fi
}

verify() { # keyless Sigstore: the certificate must name this repo's docker.yml at a v* tag
  # a private image: the registry login is handed to cosign read-only
  set --
  if [ -n "$TOKEN" ]; then registry_login; set -- -v "$DOCKER_CONFIG/config.json:/creds/config.json:ro" -e DOCKER_CONFIG=/creds; fi
  docker run --rm "$@" "ghcr.io/sigstore/cosign/cosign:$COSIGN" verify \
    --certificate-identity-regexp "^https://github.com/$REPO/\.github/workflows/docker\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$1" > /dev/null
}

latest_tag() {
  wget -qO- --header 'Accept: application/vnd.github+json' ${TOKEN:+--header "Authorization: token $TOKEN"} "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null \
    | sed -n 's/.*"tag_name": *"\(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' | head -1
}

# newer A B: true when version A > B
newer() {
  [ "$1" = "$2" ] && return 1
  [ "$(printf '%s\n%s\n' "${1#v}" "${2#v}" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" = "${1#v}" ]
}

status() { # status current latest [ok from to detail]
  mkdir -p "$STATUS_DIR"
  now=$(($(date +%s) * 1000))
  last=$(cat "$STATUS_DIR/last.json" 2>/dev/null || echo null)
  if [ $# -ge 3 ]; then
    last=$(printf '{"at":%s,"ok":%s,"from":"%s","to":"%s","detail":"%s"}' "$now" "$3" "$4" "$5" "$6")
    echo "$last" > "$STATUS_DIR/last.json"
  fi
  printf '{"current":"%s","latest":"%s","checkedAt":%s,"last":%s}\n' "$1" "$2" "$now" "$last" > "$STATUS_DIR/status.json.tmp"
  mv "$STATUS_DIR/status.json.tmp" "$STATUS_DIR/status.json"
}

auto_on() {
  [ "${AUTO_UPDATE:-on}" != off ] && [ "$(cat "$STATUS_DIR/auto" 2>/dev/null || echo on)" != off ]
}

healthy() {
  i=0
  while [ "$i" -lt "$HEALTH_TIMEOUT" ]; do
    case $(docker inspect -f '{{.State.Health.Status}}' evsiu-cinema 2>/dev/null || echo missing) in
      healthy) return 0 ;;
      unhealthy) return 1 ;;
    esac
    sleep 5; i=$((i + 5))
  done
  return 1
}

# the service versions a release lists (deploy/.env.example), written into .env; KEEP_TAGS keeps the owner's own values
tag_lines() { grep -E '^[A-Z0-9_]+_(TAG|IMAGE)=' "$1" | grep -v '^EVSIU_IMAGE=' | sed -E 's/[[:space:]]+#.*$//'; }
sync_tags() { # sync_tags FILE
  [ -f "$1" ] || return 0
  tag_lines "$1" | while IFS= read -r line; do
    k=${line%%=*}
    case ",${KEEP_TAGS:-}," in *",$k,"*) continue ;; esac
    [ "$(envget "$k")" = "${line#*=}" ] || { envset "$k" "${line#*=}"; log "  $k ${line#*=}"; }
  done
}

# every container of the stack that is meant to run must be running, and healthy where it has a check
stack_ok() {
  i=0
  while [ "$i" -lt "$HEALTH_TIMEOUT" ]; do
    bad=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null | awk '$1 != "setup" && $1 != "apk-fetch" && ($2 != "running" || $3 == "unhealthy" || $3 == "starting") {print $1}')
    [ -z "$bad" ] && return 0
    sleep 5; i=$((i + 5))
  done
  log "not running or not healthy: $(echo $bad)"
  return 1
}

# every service but this one (recreating the updater mid-update would cut it off; it is recreated last)
up_stack() {
  svcs=$(docker compose config --services 2>/dev/null | grep -vx updater | tr '\n' ' ')
  # shellcheck disable=SC2086
  docker compose up -d --remove-orphans $svcs
}

install() { # install TAG
  tag=$1
  cur=$(envget EVSIU_VERSION); prev_img=$(envget EVSIU_IMAGE)
  log "installing $tag (from ${cur:-unknown})"
  # 1. the image, checked before anything changes
  # a release is published a few minutes before CI finishes its image: not there yet = try again later, not a failure
  registry_login
  build=0
  if ! out=$(docker pull -q "$IMAGE:${tag#v}" 2>&1); then
    case $out in
      # a private image refuses a pull without a working key. With no key at all (a public copy), build the release here
      # instead, like install.sh does; a key that is set but refused is something the owner must fix: say so on Settings > Setup
      *nauthorized*|*denied*|*DENIED*)
        if [ -n "$TOKEN" ]; then
          d="GitHub key refused: make a new one (SELF-HOSTING.md)"
          log "$tag: $d"
          status "$cur" "$tag" false "$cur" "$tag" "$d"
          return 1
        fi
        log "$tag: the image can't be downloaded without a GitHub key: building $tag here instead"
        build=1 ;;
      *) log "$tag: image not published yet"; return 0 ;;
    esac
  fi
  if [ "$build" = 0 ]; then
    ref=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE:${tag#v}" | grep "^$IMAGE@sha256:" | head -1)
    if ! verify "$ref"; then
      log "signature check FAILED for $ref: not installing"
      status "$cur" "$tag" false "$cur" "$tag" "signature check failed"
      return 1
    fi
  fi
  # 2. the bundle (compose files, setup CLI) at the release tag
  prev_ref=$(git -C "$EVSIU_BUNDLE" rev-parse HEAD)
  if ! gh_git -C "$EVSIU_BUNDLE" fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag"; then
    log "$tag: couldn't download the release from GitHub"
    status "$cur" "$tag" false "$cur" "$tag" "couldn't download the update from GitHub"
    return 1
  fi
  git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$tag"
  if [ "$build" = 1 ]; then
    # keep the running build for a rollback: the new one takes the evsiu-cinema:local name
    case $prev_img in evsiu-cinema:local|'') docker tag evsiu-cinema:local evsiu-cinema:prev 2>/dev/null && prev_img=evsiu-cinema:prev ;; esac
    envset EVSIU_IMAGE evsiu-cinema:local
    if ! docker compose build -q app > "$STATUS_DIR/build.log" 2>&1; then
      log "$tag: the build failed (see $STATUS_DIR/build.log): staying on ${cur:-this version}"
      git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$prev_ref"
      envset EVSIU_IMAGE "$prev_img"
      status "$cur" "$tag" false "$cur" "$tag" "couldn't build the update here: see updater/build.log"
      return 1
    fi
    ref=evsiu-cinema:local
  fi
  echo "$prev_ref $prev_img $cur" > "$STATUS_DIR/previous"
  tag_lines "$ENVF" > "$STATUS_DIR/previous-tags"
  # 3. switch (app + every service to the versions this release lists), then make sure it all came up
  envset EVSIU_IMAGE "$ref"; envset EVSIU_VERSION "$tag"
  sync_tags "$EVSIU_BUNDLE/deploy/.env.example"
  up_stack
  if healthy && stack_ok; then
    docker compose --profile setup run --rm setup apply --skip "$SKIP_SETUP" > /dev/null 2>&1 || true
    log "now on $tag"
    status "$tag" "$tag" true "$cur" "$tag" ""
    docker compose up -d updater > /dev/null 2>&1 || true
    return 0
  fi
  log "$tag did not turn healthy: rolling back"
  rollback
  status "$cur" "$tag" false "$cur" "$tag" "rolled back: not healthy"
  return 1
}

rollback() {
  [ -f "$STATUS_DIR/previous" ] || { log "nothing to roll back to"; return 1; }
  read -r prev_ref prev_img prev_ver < "$STATUS_DIR/previous"
  git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$prev_ref"
  envset EVSIU_IMAGE "$prev_img"; envset EVSIU_VERSION "${prev_ver:-}"
  sync_tags "$STATUS_DIR/previous-tags"
  up_stack
  healthy && log "back on ${prev_ver:-the previous version}" || log "previous version is not healthy either: check 'docker compose logs app'"
}

check() { # check [force]
  cur=$(envget EVSIU_VERSION)
  tag=$(latest_tag)
  if [ -z "$tag" ]; then
    # say why on Settings > Setup when it is something the owner can fix (a private copy's key expired or was removed)
    if [ -n "$TOKEN" ] && ! wget -q -O /dev/null --header "Authorization: token $TOKEN" "https://api.github.com/repos/$REPO" 2>/dev/null \
      && wget -q -O /dev/null https://api.github.com 2>/dev/null; then
      log "GitHub refused the key (expired, or no longer invited)"
      status "${cur:-}" "" false "${cur:-}" "" "GitHub key refused: make a new one (SELF-HOSTING.md)"
    else
      log "no release found (offline, or none published yet)"
    fi
    return 0
  fi
  # the key works again: forget the old "key refused"
  grep -q 'GitHub key refused' "$STATUS_DIR/last.json" 2>/dev/null && rm -f "$STATUS_DIR/last.json"
  status "${cur:-}" "$tag"
  if [ -n "$cur" ] && ! newer "$tag" "$cur"; then return 0; fi
  auto_on || { log "$tag available; automatic updates are off"; return 0; }
  [ "${1:-}" = force ] || [ "$(date +%H | sed 's/^0//')" = "$HOUR" ] || return 0
  install "$tag" || true
}

case ${1:-loop} in
  verify) verify "$2" ;;
  rollback) rollback ;;
  now) command -v git > /dev/null || apk add -q --no-cache git; check force ;;
  loop)
    command -v git > /dev/null || apk add -q --no-cache git > /dev/null
    last=0
    while true; do
      now=$(date +%s)
      # look every EVERY_H hours, and every half hour while a found release waits for the install hour
      if [ $((now - last)) -ge $((EVERY_H * 3600)) ] || [ "$(date +%H | sed 's/^0//')" = "$HOUR" ]; then
        check || true
        last=$now
      fi
      sleep 1800
    done
    ;;
  *) echo "usage: updater.sh [loop|now|rollback|verify REF]" >&2; exit 2 ;;
esac

#!/usr/bin/env bash
# evsiu — update / pin / roll back the evsiu-cinema app image that CI publishes (ghcr.io/evsiu/evsiu-cinema).
#   ./app-update.sh status            what .env pins and what is running
#   ./app-update.sh pull [REF]        pull REF (default: the tag in .env, e.g. :main or :1.4), pin its digest in .env,
#                                     recreate the container, wait for healthy — rolls back by itself if it is not
#   ./app-update.sh rollback          back to the digest that ran before the last pull
# The private package needs `docker login ghcr.io` once (RUNBOOK §5). History: .evsiu-image-history (one ref per line).
set -euo pipefail
cd "$(dirname "$0")"
ENV_FILE=${ENV_FILE:-.env}
HISTORY=${HISTORY:-.evsiu-image-history}
REPO=ghcr.io/evsiu/evsiu-cinema
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}

current_ref() { grep -E '^EVSIU_IMAGE=' "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^"//; s/"$//'; }
set_ref() {
  if grep -qE '^EVSIU_IMAGE=' "$ENV_FILE"; then
    sed -i -E "s|^EVSIU_IMAGE=.*$|EVSIU_IMAGE=$1|" "$ENV_FILE"
  else
    echo "EVSIU_IMAGE=$1" >> "$ENV_FILE"
  fi
}
running_digest() { docker inspect --format '{{.Image}}' evsiu-cinema 2>/dev/null || true; }
repo_digest() { docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1" 2>/dev/null | grep -E "^$REPO@sha256:" | head -n 1; }

wait_healthy() {
  local waited=0 s
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    s=$(docker inspect --format '{{.State.Health.Status}}' evsiu-cinema 2>/dev/null || echo missing)
    case $s in
      healthy) echo "evsiu-cinema is healthy"; return 0 ;;
      unhealthy) echo "evsiu-cinema is UNHEALTHY"; return 1 ;;
    esac
    sleep 5
    waited=$((waited + 5))
  done
  echo "evsiu-cinema not healthy after ${HEALTH_TIMEOUT}s"
  return 1
}

recreate() { docker compose up -d --no-build --no-deps evsiu-cinema; }

cmd=${1:-status}
case $cmd in
  status)
    echo "pinned in $ENV_FILE: $(current_ref)"
    echo "running image id:   $(running_digest)"
    [ -f "$HISTORY" ] && { echo "previous pins (newest last):"; tail -n 5 "$HISTORY"; }
    ;;
  pull)
    ref=${2:-}
    if [ -z "$ref" ]; then
      ref=$(current_ref)
      case $ref in *@sha256:*) ref="$REPO:main" ;; '') ref="$REPO:main" ;; esac
    fi
    before=$(current_ref)
    docker pull "$ref"
    digest=$(repo_digest "$ref")
    [ -n "$digest" ] || { echo "no $REPO digest for $ref (is it a $REPO image?)"; exit 1; }
    if [ "$digest" = "$before" ]; then echo "already on $digest"; exit 0; fi
    [ -n "$before" ] && echo "$before" >> "$HISTORY"
    set_ref "$digest"
    echo "pinned EVSIU_IMAGE=$digest (was ${before:-unset})"
    recreate
    if ! wait_healthy; then
      echo "rolling back to ${before:-nothing}"
      if [ -n "$before" ]; then
        set_ref "$before"
        sed -i '$ d' "$HISTORY"
        recreate
        wait_healthy || true
      fi
      exit 1
    fi
    ;;
  rollback)
    [ -s "$HISTORY" ] || { echo "no history in $HISTORY"; exit 1; }
    prev=$(tail -n 1 "$HISTORY")
    set_ref "$prev"
    sed -i '$ d' "$HISTORY"
    echo "EVSIU_IMAGE=$prev"
    recreate
    wait_healthy
    ;;
  -h|--help) sed -n '2,8p' "$0" ;;
  *) echo "usage: $0 status|pull [REF]|rollback" >&2; exit 1 ;;
esac

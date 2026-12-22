#!/usr/bin/env bash
# Before and after numbers for a playback change, on the real server, without touching the live app.
#   sudo bash run.sh <old server/dist> <new server/dist> pick                 lists films with their sound tracks
#   sudo bash run.sh <old server/dist> <new server/dist> play <jf-id> <chrome|dolby> <start s> <jump s> [audio index] [film path for the speaker check]
# Both versions run side by side in throwaway containers made from the live image. They read the same files read-only, keep their state in
# themselves, know no other service than Jellyfin, and reach Jellyfin only through guard.mjs, which refuses everything but reads and test
# conversions. No resume point moves. Nothing starts while somebody is watching. Both containers are removed at the end.
set -euo pipefail
OLD=$(realpath "$1"); NEW=$(realpath "$2"); CMD=$3; shift 3
HERE=$(cd "$(dirname "$0")" && pwd); APP=evsiu-cinema
ENVF=$(mktemp); chmod 600 "$ENVF"
cleanup() {
  for x in old new; do docker exec evsiu-measure-$x wget -qO- http://127.0.0.1:8199/__end 2>/dev/null && echo; docker rm -f evsiu-measure-$x >/dev/null 2>&1 || true; done
  rm -f "$ENVF"
}
JF=$(docker exec $APP printenv JELLYFIN_URL); KEY=$(docker exec $APP printenv JELLYFIN_API_KEY)
busy() {
  docker logs --since 120s $APP 2>&1 | grep -qE '/api/(stream|livehls)/' && return 0
  docker exec $APP sh -c 'wget -qO- --header "Authorization: MediaBrowser Token=\"$JELLYFIN_API_KEY\"" "$JELLYFIN_URL/Sessions"' | grep -q '"NowPlayingItem"'
}
if busy; then echo "SOMEBODY IS WATCHING: nothing was started"; rm -f "$ENVF"; exit 3; fi
trap cleanup EXIT
cat > "$ENVF" <<EOF
NODE_ENV=production
MODE=live
PORT=8080
JF_REAL=$JF
JELLYFIN_URL=http://127.0.0.1:8199
JELLYFIN_API_KEY=$KEY
CACHE_DIR=/tmp/c
STATE_DIR=/tmp/s
WARM_ROOTS=$(docker exec $APP printenv WARM_ROOTS)
RCLONE_MOUNT_ROOT=$(docker exec $APP printenv RCLONE_MOUNT_ROOT || true)
KEEP_PASSWORDS=1
EGRESS_PROXY=http://127.0.0.1:9
EGRESS_DIRECT_HOSTS=off
PREVIEW_PROXY=http://127.0.0.1:9
PREVIEW_YTDLP_AUTOUPDATE=0
HEADSTORE=off
NETFLIX_TOP10=off
HOME_PRECOMPUTE=off
IPTV_ORG=off
LIVE_CHECK=off
EOF
for x in old new; do
  [ $x = old ] && D=$OLD || D=$NEW
  docker run -d --name evsiu-measure-$x --user 568:568 --memory 1g --cpus 3 --env-file "$ENVF" --volumes-from $APP:ro \
    -v "$D":/app/server/dist:ro -v "$HERE":/measure:ro evsiu-cinema:local \
    sh -c 'node /measure/guard.mjs & exec node --disable-warning=ExperimentalWarning server/dist/index.js' >/dev/null
done
for x in old new; do for _ in $(seq 40); do docker exec evsiu-measure-$x wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 && break; sleep 1; done; done
m() { local x=$1; shift; docker exec "$@" -e LABEL=$x evsiu-measure-$x node /measure/measure.mjs; }
case $CMD in
  pick) m new -e MODE=pick ;;
  play)
    ID=$1 CAPS=$2 AT=$3 JUMP=$4 AUDIO=${5:-} FILM=${6:-}
    A=(-e ITEM="$ID" -e CAPS="$CAPS" -e AT="$AT" -e JUMP="$JUMP" -e AUDIO="$AUDIO" -e PROFILE="${PROFILE:-}")
    echo "ffmpeg wrapper $(sha1sum /mnt/apps/appdata/jellyfin/evsiu-ffmpeg/ffmpeg | cut -c1-8)"
    # the first pass only reads the film's pieces in, so that both versions find them saved; then old, new, new, old
    echo "warm-up (not counted)"; m old "${A[@]}" -e ROUNDS=3
    for x in old new new old; do
      if busy; then echo "SOMEBODY STARTED WATCHING: stopped"; exit 3; fi
      m $x "${A[@]}" -e ROUNDS=3; docker exec evsiu-measure-$x wget -qO- http://127.0.0.1:8199/__end; echo
    done
    [ -z "$FILM" ] || for x in old new; do echo "speakers $x"; m $x "${A[@]}" -e SPEAKERS="$FILM"; done ;;
  *) echo "pick or play"; exit 2 ;;
esac

#!/usr/bin/env bash
# Starts a throwaway Jellyfin (the NAS's pinned version) on the clips and prints JF_URL / JF_TOKEN / JF_USER for run.ts.
# CI only: the user and password are generated per run and never leave the runner.
#   tests/av-sync/jellyfin-up.sh <clips dir> [tag=10.11.11]   (appends to $GITHUB_ENV when set)
set -euo pipefail
CLIPS=$(cd "${1:?clips dir}" && pwd)
TAG=${2:-10.11.11}
URL=http://127.0.0.1:8096
docker rm -f evsiu-av-jf >/dev/null 2>&1 || true
docker run -d --name evsiu-av-jf -p 8096:8096 -v "$CLIPS:/media:ro" "jellyfin/jellyfin:$TAG" >/dev/null
for _ in $(seq 1 120); do curl -fsS "$URL/System/Info/Public" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$URL/System/Info/Public"; echo
H='Authorization: MediaBrowser Client="evsiu-av-sync", Device="ci", DeviceId="evsiu-av-sync", Version="1"'
# /System/Info/Public answers while the server is still starting (the wizard routes give 503 until it is up)
for _ in $(seq 1 120); do curl -fsS -H "$H" "$URL/Startup/Configuration" >/dev/null 2>&1 && break; sleep 1; done
PW=$(head -c 18 /dev/urandom | base64 | tr -dc A-Za-z0-9)
curl -fsS -X POST -H "$H" -H 'content-type: application/json' "$URL/Startup/Configuration" -d '{"UICulture":"en-US","MetadataCountryCode":"US","PreferredMetadataLanguage":"en"}'
curl -fsS -H "$H" "$URL/Startup/User" >/dev/null
curl -fsS -X POST -H "$H" -H 'content-type: application/json' "$URL/Startup/User" -d "{\"Name\":\"ci\",\"Password\":\"$PW\"}"
curl -fsS -X POST -H "$H" "$URL/Startup/Complete"
AUTH=$(curl -fsS -X POST -H "$H" -H 'content-type: application/json' "$URL/Users/AuthenticateByName" -d "{\"Username\":\"ci\",\"Pw\":\"$PW\"}")
TOKEN=$(echo "$AUTH" | python3 -c 'import json,sys;print(json.load(sys.stdin)["AccessToken"])')
USERID=$(echo "$AUTH" | python3 -c 'import json,sys;print(json.load(sys.stdin)["User"]["Id"])')
TH="Authorization: MediaBrowser Client=\"evsiu-av-sync\", Device=\"ci\", DeviceId=\"evsiu-av-sync\", Version=\"1\", Token=\"$TOKEN\""
curl -fsS -X POST -H "$TH" -H 'content-type: application/json' "$URL/Library/VirtualFolders?name=clips&collectionType=homevideos&paths=%2Fmedia&refreshLibrary=true" -d '{"LibraryOptions":{"EnableRealtimeMonitor":false,"EnableChapterImageExtraction":false,"EnableTrickplayImageExtraction":false}}'
want=$(find "$CLIPS" -maxdepth 1 -name 'sync-*' | wc -l)
for _ in $(seq 1 180); do
  n=$(curl -fsS -H "$TH" "$URL/Items?Recursive=true&IncludeItemTypes=Movie,Video&UserId=$USERID" | python3 -c 'import json,sys;print(len(json.load(sys.stdin)["Items"]))')
  [ "$n" -ge "$want" ] && break
  sleep 2
done
echo "jellyfin $TAG: $n of $want clips indexed"
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "::add-mask::$TOKEN"
  { echo "JF_URL=$URL"; echo "JF_TOKEN=$TOKEN"; echo "JF_USER=$USERID"; } >>"$GITHUB_ENV"
else
  echo "JF_URL=$URL JF_USER=$USERID (token in JF_TOKEN of this shell only)"
fi

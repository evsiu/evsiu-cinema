#!/usr/bin/env bash
# After an install: is it really usable? Every service up, the app answers on the home address, and Jellyfin converts a
# film this machine made (the step that fails when the graphics settings don't fit the computer).
#   sudo tests/install-e2e/check.sh [/opt/evsiu]
set -uo pipefail
DIR=${1:-/opt/evsiu}
ENVF=$DIR/deploy/home/.env
bad=0
ok() { echo "  ✓ $*"; }
no() { echo "  ✗ $*"; bad=1; }
v() { grep -E "^$1=" "$ENVF" | tail -1 | cut -d= -f2- | sed "s/^'\(.*\)'\$/\1/"; }
data=$(v EVSIU_DATA) port=$(v APP_PORT) ip=$(hostname -I | awk '{print $1}')

for s in $(cd "$DIR/deploy/home" && docker compose --env-file .env config --services | sort); do
  c=$(cd "$DIR/deploy/home" && docker compose --env-file .env ps -a --format '{{.Name}}' "$s" 2>/dev/null | head -1)
  st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${c:-$s}" 2>/dev/null || echo missing)
  # a restart counts: a service that crashes and comes back looks healthy at any one moment
  n=$(docker inspect -f '{{.RestartCount}}' "${c:-$s}" 2>/dev/null || echo 0)
  case $st in healthy|running) if [ "$n" -gt 2 ]; then no "$s keeps restarting ($n times)"; else ok "$s"; fi ;; *) no "$s is $st" ;; esac
done

curl -fsS -m 10 "http://$ip:$port/healthz" | grep -q '"ok":true' && ok "the app answers at http://$ip:$port" || no "the app doesn't answer at http://$ip:$port"
curl -fsS -m 10 "http://$ip:$port/" | grep -qi '<div id="root"' && ok "the web app loads" || no "the web app doesn't load"

# Radarr and Sonarr work through the app: they test the connection when it is saved, so what is listed here answered
for a in radarr:7878:RADARR_API_KEY sonarr:8989:SONARR_API_KEY; do
  IFS=: read -r n p k <<<"$a"
  # in the container: these ports aren't open to the network on every install
  arr() { docker exec "$n" curl -fsS -m 20 -H "X-Api-Key: $(v "$k")" "http://127.0.0.1:$p/api/v3/$1"; }
  arr downloadclient | tr -d ' \n' | grep -q '"value":"/api/hooks/sab"' && ok "$n downloads through the app" || no "$n doesn't download through the app"
  arr notification | tr -d ' \n' | grep -q '"name":"evsiu-media"' && ok "$n tells the app about new files" || no "$n doesn't tell the app about new files"
done
docker exec evsiu-cinema sh -c 'ls /altmount >/dev/null && ls /rclone-cache >/dev/null' && ok "the app can read AltMount's and rclone's notes" || no "the app can't read AltMount's or rclone's notes"

# a 20 s 10-bit HEVC film with 5.1 sound: a browser can't play it as it is, so Jellyfin has to convert it
jf=http://127.0.0.1:8096 key=$(v JELLYFIN_API_KEY)
film="$data/media/movies/Install Check (2020)"
mkdir -p "$film"
docker exec -i jellyfin sh -c 'cd /cache && /usr/lib/jellyfin-ffmpeg/ffmpeg -v error -y -f lavfi -i testsrc2=s=1280x720:r=24 -f lavfi -i "anoisesrc=a=0.1" -t 20 -c:v libx265 -x265-params log-level=error -preset ultrafast -pix_fmt yuv420p10le -c:a ac3 -ac 6 install-check.mkv' \
  && docker cp -q jellyfin:/cache/install-check.mkv "$film/Install Check (2020).mkv" && chown -R "$(v PUID):$(v PGID)" "$film"
curl -fsS -X POST "$jf/Library/Refresh" -H "Authorization: MediaBrowser Token=\"$key\"" || no "Jellyfin refuses the key the installer made"
id=
for _ in $(seq 1 40); do
  id=$(curl -fsS "$jf/Items?recursive=true&includeItemTypes=Movie&searchTerm=Install%20Check" -H "Authorization: MediaBrowser Token=\"$key\"" | sed -n 's/.*"Id":"\([0-9a-f]*\)".*/\1/p' | head -1)
  [ -n "$id" ] && break
  sleep 3
done
if [ -z "$id" ]; then no "a film put in the library never shows up in Jellyfin"
else
  ok "a film put in the library shows up"
  # Jellyfin only knows how long a film is once it has read the file, and refuses to convert it before that
  for _ in $(seq 1 30); do
    curl -fsS -X POST "$jf/Items/$id/PlaybackInfo" -H "Authorization: MediaBrowser Token=\"$key\"" -H 'Content-Type: application/json' -d '{}' 2>/dev/null | grep -q '"RunTimeTicks":[1-9]' && break
    curl -fsS -X POST "$jf/Items/$id/Refresh?metadataRefreshMode=FullRefresh&imageRefreshMode=None" -H "Authorization: MediaBrowser Token=\"$key\"" || true
    sleep 3
  done
  q="DeviceId=check&MediaSourceId=$id&VideoCodec=h264&AudioCodec=aac&VideoBitrate=2000000&AudioBitrate=192000&MaxAudioChannels=2&SegmentContainer=ts&PlaySessionId=check$RANDOM&ApiKey=$key"
  seg=$(curl -fsS "$jf/Videos/$id/main.m3u8?$q" | grep -m1 '^hls1')
  t=$(date +%s)
  if [ -n "$seg" ] && curl -fsS -m 90 -o /tmp/install-check.ts "$jf/Videos/$id/$seg" && [ "$(stat -c %s /tmp/install-check.ts)" -gt 20000 ]; then ok "Jellyfin converts it for a browser (first piece in $(($(date +%s) - t)) s)"
  else
    no "Jellyfin can't convert video on this computer"
    f=$(ls -t "$data"/config/jellyfin/log/FFmpeg* 2>/dev/null | head -1); [ -z "$f" ] || { grep -o '"\?/.*ffmpeg.*' "$f" | head -1 | cut -c1-900; tail -8 "$f"; }
    grep -h '\[ERR\]' "$data"/config/jellyfin/log/log_*.log 2>/dev/null | tail -3 | cut -c1-600
  fi
fi
rm -rf "$film"
exit $bad

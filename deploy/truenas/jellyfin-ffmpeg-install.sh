#!/usr/bin/env bash
# Jellyfin start-speed wrapper (deploy/truenas/jellyfin-ffmpeg/ffmpeg): copies it into Jellyfin's config volume and points the
# TrueNAS Jellyfin app at it (JELLYFIN_FFMPEG). Jellyfin restarts once. Why and what it changes: the comment in the wrapper.
#   MODE=dry (default)  show what would change
#   MODE=apply          install + app update (refuses while anyone is playing; FORCE=1 overrides)
#   MODE=undo           point Jellyfin back at its own ffmpeg (app update) and leave the files
#   Instant off without a restart: touch $DEST/off   (the wrapper becomes a plain pass-through; rm the file to turn it back on)
# Run on the NAS as root: sudo MODE=apply bash jellyfin-ffmpeg-install.sh
set -euo pipefail
MODE=${MODE:-dry}
APP=${APP:-jellyfin}
CONF=${CONF:-/mnt/apps/appdata/jellyfin}          # host path of Jellyfin's /config
DEST=$CONF/evsiu-ffmpeg                            # host path; /config/evsiu-ffmpeg inside the container
INNER=/config/evsiu-ffmpeg/ffmpeg
REAL=/usr/lib/jellyfin-ffmpeg
CT=${CT:-ix-jellyfin-jellyfin-1}
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=${SRC:-$HERE/jellyfin-ffmpeg/ffmpeg}

playing() {
  local key; key=$(grep -E '^JELLYFIN_API_KEY=' /mnt/apps/appdata/evsiu-cinema/app.env 2>/dev/null | cut -d= -f2- | tr -d '"' || true)
  [ -n "$key" ] || { echo "no Jellyfin API key in evsiu-cinema app.env: can't check for plays" >&2; return 0; }
  docker exec "$CT" curl -s -H "Authorization: MediaBrowser Token=\"$key\"" http://localhost:8096/Sessions \
    | python3 -c 'import json,sys; n=[s for s in json.load(sys.stdin) if s.get("NowPlayingItem")]; [print("PLAYING", s.get("DeviceName"), "|", s["NowPlayingItem"].get("Name")) for s in n]; sys.exit(0 if n else 1)'
}

set_env() { # $1 = value or "" to remove
  python3 - "$APP" "$1" "$MODE" <<'PY'
import json, sys, time
from truenas_api_client import Client
app, val, mode = sys.argv[1:4]
with Client() as c:
    cfg = c.call('app.config', app)
    envs = [e for e in (cfg.get('jellyfin') or {}).get('additional_envs', []) if e.get('name') != 'JELLYFIN_FFMPEG']
    if val: envs.append({'name': 'JELLYFIN_FFMPEG', 'value': val})
    print('additional_envs now :', (cfg.get('jellyfin') or {}).get('additional_envs'))
    print('additional_envs new :', envs)
    if mode == 'dry': sys.exit(0)
    b = f'/mnt/apps/appdata/evsiu-cinema/jellyfin-app-backup-{time.strftime("%Y%m%d-%H%M%S")}.json'
    json.dump(cfg, open(b, 'w')); print('backup', b)
    c.call('app.update', app, {'values': {'jellyfin': {**cfg.get('jellyfin', {}), 'additional_envs': envs}}}, job=True)
    print('app.update done')
PY
}

wait_up() {
  for i in $(seq 1 60); do
    docker exec "$CT" curl -sf http://localhost:8096/health >/dev/null 2>&1 && { echo "Jellyfin healthy"; return 0; }
    sleep 3
  done
  echo "Jellyfin not healthy after 3 min" >&2; return 1
}

case "$MODE" in
  dry|apply)
    [ -f "$SRC" ] || { echo "wrapper not found: $SRC" >&2; exit 1; }
    sh -n "$SRC"
    echo "wrapper: $SRC -> $DEST/ffmpeg ($INNER in the container)"
    if [ "$MODE" = apply ]; then
      if playing && [ "${FORCE:-0}" != 1 ]; then echo "someone is playing: not restarting Jellyfin (FORCE=1 overrides)" >&2; exit 2; fi
      mkdir -p "$DEST"
      install -m 755 "$SRC" "$DEST/ffmpeg"
      # (a link to Jellyfin's own ffprobe until 27 Dec 2026: taken away first, so the file is not written through it)
      rm -f "$DEST/ffprobe"
      install -m 755 "$(dirname "$SRC")/ffprobe" "$DEST/ffprobe"
      ln -sfn "$REAL/vainfo" "$DEST/vainfo"
      rm -f "$DEST/off"
      chown -R 568:568 "$DEST"
      # the wrapper must answer like ffmpeg inside the container before Jellyfin is pointed at it
      docker exec "$CT" "$INNER" -hide_banner -version | head -1
    fi
    set_env "$INNER"
    [ "$MODE" = apply ] || exit 0
    wait_up
    docker exec "$CT" printenv JELLYFIN_FFMPEG
    docker exec "$CT" sh -c 'grep -h "FFmpeg:\|ffmpeg path\|EncoderAppPath" /config/log/log_*.log 2>/dev/null | tail -2' || true
    ;;
  undo)
    if playing && [ "${FORCE:-0}" != 1 ]; then echo "someone is playing: not restarting Jellyfin (FORCE=1 overrides)" >&2; exit 2; fi
    MODE=apply set_env ""
    wait_up
    docker exec "$CT" printenv JELLYFIN_FFMPEG
    ;;
  *) echo "MODE must be dry, apply or undo" >&2; exit 1 ;;
esac

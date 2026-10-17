#!/usr/bin/env bash
# evsiu Cinema on TrueNAS SCALE — run as root in System → Shell (after `sudo -i`, then `bash`):
#   bash /mnt/tank/backups/incoming/install.sh
# Idempotent: re-running rebuilds the image from the newest source tarball and redeploys the app.
# It never prints a secret. Keys go into /mnt/apps/appdata/evsiu-cinema/app.env (0600, owner apps 568).
set -euo pipefail
echo "evsiu Cinema installer r3 (2026-10-17)"

BASE=/mnt/apps/appdata/evsiu-cinema
INCOMING=/mnt/tank/backups/incoming
TARBALL=$INCOMING/evsiu-cinema-src.tar.gz
APP=evsiu-cinema
PORT=""

say() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root (sudo -i first)"
mkdir -p "$BASE"/{config,cache,heads,apk} /mnt/tank/backups/evsiu-cinema
chown -R 568:568 "$BASE"/{config,cache,heads,apk} /mnt/tank/backups/evsiu-cinema

say "1/6 Source"
if [ -f "$TARBALL" ]; then
  rm -rf "$BASE/src.new" && mkdir "$BASE/src.new"
  tar -xzf "$TARBALL" -C "$BASE/src.new"
  rm -rf "$BASE/src" && mv "$BASE/src.new" "$BASE/src"
fi
[ -f "$BASE/src/Dockerfile" ] || die "no source: copy evsiu-cinema-src.tar.gz into \\\\192.168.12.90\\backups\\incoming"
echo "source ok: $(sha256sum "$TARBALL" 2>/dev/null | cut -c1-12)"

say "2/6 Build the image (3–6 min the first time)"
docker build -t evsiu-cinema:local "$BASE/src" > "$BASE/build.log" 2>&1 || { tail -30 "$BASE/build.log"; die "build failed (log: $BASE/build.log)"; }
echo "image built: $(docker image inspect -f '{{.Id}}' evsiu-cinema:local | cut -c8-19)"

say "3/6 API keys"
ENVF=$BASE/app.env
touch "$ENVF"; chmod 600 "$ENVF"
setkey() { # setkey NAME VALUE — replace or append without echoing the value
  local name=$1 val=$2 tmp
  tmp=$(mktemp); grep -v "^$name=" "$ENVF" > "$tmp" || true
  printf '%s=%s\n' "$name" "$val" >> "$tmp"; cat "$tmp" > "$ENVF"; rm -f "$tmp"
}
seerr=$(python3 -c "import json;print(json.load(open('/mnt/apps/appdata/seerr/settings.json'))['main']['apiKey'])" 2>/dev/null || true)
radarr=$(sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' /mnt/apps/appdata/radarr/config.xml 2>/dev/null || true)
sonarr=$(sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' /mnt/apps/appdata/sonarr/config.xml 2>/dev/null || true)
[ -n "$seerr" ] && setkey SEERR_API_KEY "$seerr" && echo "Seerr key: found"
[ -n "$radarr" ] && setkey RADARR_API_KEY "$radarr" && echo "Radarr key: found"
[ -n "$sonarr" ] && setkey SONARR_API_KEY "$sonarr" && echo "Sonarr key: found"
unset seerr radarr sonarr

if ! grep -q '^JELLYFIN_API_KEY=.' "$ENVF"; then
  cat <<'EOF'

Jellyfin needs an API key for evsiu Cinema:
  1. Open http://192.168.12.90:8096 → sign in → Dashboard (☰ → Dashboard) → API Keys → "+"
  2. App name: evsiu-cinema → OK, then copy the new key
  3. Paste it below (Shift+Insert), then Enter. Nothing shows while you paste.
EOF
  read -rsp 'Jellyfin API key: ' jk; echo
  jk=$(printf '%s' "$jk" | tr -d '[:space:]')
  # Jellyfin 12 dropped the legacy X-Emby-Token header: use the Authorization scheme the app itself uses
  code=$(curl -s -o /dev/null -w '%{http_code}' \
    -H "Authorization: MediaBrowser Client=\"evsiu-cinema-setup\", Device=\"truenas\", DeviceId=\"evsiu-setup\", Version=\"1\", Token=\"$jk\"" \
    http://127.0.0.1:8096/System/Info)
  if [ "$code" != 200 ]; then
    echo "Jellyfin answered HTTP $code for a ${#jk}-character key (Jellyfin keys are 32 characters)."
    die "key not accepted — in Jellyfin → Dashboard → API Keys, copy the long key (not the app name), then re-run"
  fi
  setkey JELLYFIN_API_KEY "$jk"; unset jk
  echo "Jellyfin key: verified"
fi
chown 568:568 "$ENVF"; chmod 600 "$ENVF"

say "4/6 Install / update the TrueNAS app '$APP'"
COMPOSE=$BASE/src/deploy/truenas/compose.yml
[ -f "$COMPOSE" ] || die "missing $COMPOSE in the source tarball"
in_use() { ss -Hltn "sport = :$1" | grep -q . ; }
current=$(docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{(index $b 0).HostPort}}{{end}}' evsiu-cinema 2>/dev/null || true)
for p in $current 8473 8474 8475 8490 9473; do
  if [ "$p" = "$current" ] || ! in_use "$p"; then PORT=$p; break; fi
done
[ -n "$PORT" ] || die "no free port among 8473-8475, 8490, 9473"
echo "host port: $PORT"
payload=$(python3 - "$COMPOSE" "$APP" "$PORT" <<'PY'
import json, sys
import re
text = open(sys.argv[1]).read().replace("__EVSIU_PORT__", sys.argv[3])
text = re.sub(r'-\s*"\d+:8080"', '- "%s:8080"' % sys.argv[3], text)   # older source tarballs hard-coded 8190
print(json.dumps({"compose": text, "name": sys.argv[2]}))
PY
)
compose_json=$(python3 -c 'import json,sys; print(json.dumps(json.loads(sys.argv[1])["compose"]))' "$payload")
if midclt call app.query "[[\"name\",\"=\",\"$APP\"]]" | grep -q "\"name\": *\"$APP\""; then
  midclt call -j app.update "$APP" "{\"custom_compose_config_string\": $compose_json}" > /dev/null
  midclt call -j app.redeploy "$APP" > /dev/null || true
  echo "app updated"
else
  midclt call -j app.create "{\"app_name\": \"$APP\", \"custom_app\": true, \"custom_compose_config_string\": $compose_json}" > /dev/null
  echo "app created"
fi

say "5/6 Health"
for _ in $(seq 1 30); do
  if curl -fs "http://127.0.0.1:$PORT/healthz" > /dev/null; then ok=1; break; fi
  sleep 3
done
[ "${ok:-}" = 1 ] || { docker logs --tail 40 evsiu-cinema 2>&1 | sed -E 's/(key|token|secret)=[^ &]+/\1=…/Ig'; die "app not healthy yet"; }
curl -fs "http://127.0.0.1:$PORT/api/config"; echo

say "6/6 Done"
cat <<EOF
evsiu Cinema is running:   http://192.168.12.90:$PORT
Next (Claude walks you through it): NPM proxy host cinema.evsiu.com → 192.168.12.90:$PORT,
AdGuard rewrite cinema.evsiu.com → 192.168.12.90, Cloudflare tunnel hostname (UI only, video blocked).
EOF

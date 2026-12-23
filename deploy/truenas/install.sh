#!/usr/bin/env bash
# evsiu Media on TrueNAS SCALE — run as root in System → Shell (after `sudo -i`, then `bash`):
#   bash /mnt/tank/backups/incoming/install.sh
# Idempotent: re-running rebuilds the image from the newest source tarball and redeploys the app.
# It never prints a secret. Keys go into /mnt/apps/appdata/evsiu-cinema/app.env (0600, owner apps 568).
set -euo pipefail
echo "evsiu Media installer r9 (2026-10-26)"

BASE=/mnt/apps/appdata/evsiu-cinema
INCOMING=/mnt/tank/backups/incoming
# newest source tarball dropped into incoming (any name starting evsiu-cinema-src)
TARBALL=$(find "$INCOMING" -maxdepth 1 -name "evsiu-cinema-src*.tar.gz" -printf "%T@ %p\n" 2>/dev/null | sort -rn | head -1 | cut -d" " -f2-)
APP=evsiu-cinema
PORT=""
# the build's name: evsiu-cinema-src-<commit>.tar.gz → <commit>, shown by /api/config so you can tell which build is running
VERSION=$(basename "${TARBALL:-x}" | sed -n 's/^evsiu-cinema-src-\(.*\)\.tar\.gz$/\1/p'); VERSION=${VERSION:-dev}

say() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root (sudo -i first)"
mkdir -p "$BASE"/{config,cache,heads,apk} /mnt/tank/backups/evsiu-cinema /mnt/apps/appdata/evsiu-ondemand/rclone-cache/vfsMeta/usenet
chown -R 568:568 "$BASE"/{config,cache,heads,apk} /mnt/tank/backups/evsiu-cinema

say "1/6 Source"
if [ -n "$TARBALL" ] && [ -f "$TARBALL" ]; then
  echo "using $(basename "$TARBALL")"
  rm -rf "$BASE/src.new" && mkdir "$BASE/src.new"
  tar -xzf "$TARBALL" -C "$BASE/src.new"
  rm -rf "$BASE/src" && mv "$BASE/src.new" "$BASE/src"
fi
[ -f "$BASE/src/Dockerfile" ] || die "no source: copy evsiu-cinema-src.tar.gz into \\\\<NAS_IP>\\backups\\incoming"
echo "source ok: $(sha256sum "$TARBALL" 2>/dev/null | cut -c1-12) (build $VERSION)"

# Fire TV / Android TV app: the newest evsiu-cinema-firetv-*.apk dropped into incoming is served at /get/firetv
APK=$(find "$INCOMING" -maxdepth 1 -name "evsiu-cinema-firetv-*.apk" -printf "%T@ %p\n" 2>/dev/null | sort -rn | head -1 | cut -d" " -f2-)
if [ -n "$APK" ]; then
  install -m 0644 -o 568 -g 568 "$APK" "$BASE/apk/evsiu-cinema-androidtv.apk"
  echo "Fire TV app: $(basename "$APK") → served at /get/firetv"
fi

say "2/6 Build the image (3–6 min the first time)"
docker build --build-arg BUILD_SHA="$VERSION" -t evsiu-cinema:local "$BASE/src" > "$BASE/build.log" 2>&1 || { tail -30 "$BASE/build.log"; die "build failed (log: $BASE/build.log)"; }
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
prowlarr=$(sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' /mnt/apps/appdata/prowlarr/config.xml 2>/dev/null || true)
[ -n "$prowlarr" ] && setkey PROWLARR_API_KEY "$prowlarr" && echo "Prowlarr key: found"
unset seerr radarr sonarr prowlarr
# this NAS's LAN address and the home subnet: kept in app.env, never in git. The first run takes them from the
# environment (NAS_IP=… LAN_CIDRS=… bash install.sh) or detects them (default route's interface, its /24).
getenvf() { sed -n "s/^$1=//p" "$ENVF" | tail -1; }
NAS_IP=${NAS_IP:-$(getenvf NAS_IP)}
[ -n "$NAS_IP" ] || NAS_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
[[ $NAS_IP =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "set NAS_IP=<this NAS's LAN address> in $ENVF, then re-run"
LAN_CIDRS=${LAN_CIDRS:-$(getenvf LAN_CIDRS)}
LAN_CIDRS=${LAN_CIDRS:-${NAS_IP%.*}.0/24}
setkey NAS_IP "$NAS_IP"; setkey LAN_CIDRS "$LAN_CIDRS"
echo "LAN: this NAS is $NAS_IP, home is $LAN_CIDRS (from $ENVF)"
# phone alerts ("ready" / "failed") go to the local ntfy the VPN guard already uses; set only when the person has not chosen their own
grep -q '^NTFY_TOPIC=.' "$ENVF" || { setkey NTFY_URL "${NTFY_URL:-http://$NAS_IP:8097}"; setkey NTFY_TOPIC "${NTFY_TOPIC:-vpn-guard}"; echo "ntfy alerts: on (topic vpn-guard)"; }

if ! grep -q '^JELLYFIN_API_KEY=.' "$ENVF"; then
  cat <<EOF

Jellyfin needs an API key for evsiu Media:
  1. Open http://$NAS_IP:8096 → sign in → Dashboard (☰ → Dashboard) → API Keys → "+"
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
# the compose file travels inside this script (so only install.sh has to be copied for a fix)
COMPOSE=$BASE/compose.yml
cat > "$COMPOSE" <<'COMPOSE_EOF'
# evsiu Media as a TrueNAS SCALE (25.10) Custom App, next to the apps Edison already runs there
# (Jellyfin, Seerr, Radarr, Sonarr, Sportarr, NPM, AdGuard, Tailscale, Cloudflared …).
# TrueNAS owns the iGPU and most of the RAM on this NAS, so the app runs here instead of a Proxmox LXC.
#
# Install: Apps → Discover → ⋮ → Install via YAML, name "evsiu-cinema", paste this file with the values from
# /mnt/apps/appdata/evsiu-cinema/app.env substituted (deploy/truenas/install.sh does exactly that via midclt).
# Image: built on the NAS from the private repo (deploy/truenas/install.sh) — no registry login needed.
services:
  evsiu-cinema:
    image: evsiu-cinema:local
    pull_policy: never
    container_name: evsiu-cinema
    restart: unless-stopped
    user: "568:568"
    env_file:
      - /mnt/apps/appdata/evsiu-cinema/app.env
    environment:
      MODE: live
      PORT: "8080"
      TZ: America/Phoenix
      # the other apps are separate TrueNAS projects (own networks) → reach them on the host's LAN address
      JELLYFIN_URL: http://__NAS_IP__:8096
      SEERR_URL: http://__NAS_IP__:5055
      RADARR_URL: http://__NAS_IP__:7878
      SONARR_URL: http://__NAS_IP__:8989
      PROWLARR_URL: http://__NAS_IP__:9696
      # third-party stream hosts (live relay, probes, logos, guide feeds) only through the VPN (gluetun HTTP proxy); fails closed
      EGRESS_PROXY: http://__NAS_IP__:8899
      PREVIEW_PROXY: "off"   # trailers go out directly: YouTube blocks the VPN IP ("confirm you are not a bot")
      STATE_DIR: /config
      STATE_BACKUP_DIR: /backups
      STATE_BACKUP_AT: "03:30"
      STATE_BACKUP_KEEP: "30"
      CACHE_DIR: /cache
      # head store on the NVMe apps pool. ZFS caches it in ARC (elastic: ARC shrinks under memory pressure),
      # so the page-cache controller is kept conservative here.
      HEADSTORE_DIR: /heads
      HEADSTORE_GB: "150"
      HEADSTORE_PINNED_DIR: /heads-pinned
      HEADSTORE_PINNED_GB: "2"
      MEM_FLOOR_GB: "6"
      MEM_MEMINFO: /proc/meminfo
      MEM_CGROUP_DIR: /sys/fs/cgroup
      MEM_PSI: /proc/pressure/memory
      ANDROID_APK_DIR: /apk
      # on-demand layer (ondemand-install.sh): library entries are symlinks into the rclone mount of AltMount's WebDAV,
      # visible here at the same absolute path; warming follows the symlink (realpath) into the mount
      WARM_ROOTS: /mnt/apps/appdata/evsiu-ondemand/mount,/media
      RCLONE_MOUNT_ROOT: /mnt/apps/appdata/evsiu-ondemand/mount
      RCLONE_VFS_META_DIR: /rclone-meta
      VFS_CACHE_MAX_GB: "200"
      MAINTAINERR_URL: http://__NAS_IP__:6246
      SPORTARR_URL: http://__NAS_IP__:1867
      APP_VERSION: "__EVSIU_VERSION__"
      PUBLIC_URL: https://media.evsiu.com
      SERVER_NAME: evsiu
      TRUSTED_PROXIES: __NAS_IP__/32,172.16.0.0/12,127.0.0.0/8
      LAN_CIDRS: __LAN_CIDRS__
      REQUIRE_ADMIN_2FA: "true"
      TUNNEL_STREAMING: block
      REQUIRE_ACCESS_ON_TUNNEL: "true"
      DEFAULT_MAX_STREAMS: "2"
      DEFAULT_REMOTE_MBPS: "8"
      LINE_MBPS: "223"
    tmpfs:
      - /heads-pinned:size=2g,mode=1777
    volumes:
      - /mnt/apps/appdata/evsiu-cinema/config:/config
      - /mnt/apps/appdata/evsiu-cinema/cache:/cache
      - /mnt/apps/appdata/evsiu-cinema/heads:/heads
      - /mnt/apps/appdata/evsiu-cinema/apk:/apk:ro
      - /mnt/tank/backups/evsiu-cinema:/backups
      - /mnt/tank/media:/media:ro
      - type: bind                        # the rclone mount (evsiu-ondemand app); rslave: a remount reaches us
        source: /mnt/apps/appdata/evsiu-ondemand/mount
        target: /mnt/apps/appdata/evsiu-ondemand/mount
        read_only: true
        bind:
          propagation: rslave
      - /mnt/apps/appdata/evsiu-ondemand/rclone-cache/vfsMeta/usenet:/rclone-meta:ro
      - /mnt/apps/appdata/evsiu-ondemand/altmount/.nzbs:/altmount-nzbs:ro   # AltMount's stored NZBs: the PAR2 integrity check reads them (integrity.ts)
    ports:
      - "__EVSIU_PORT__:8080"   # install.sh picks a free host port (8095 is qBittorrent here); default 8473
      - "127.0.0.1:8474:8081"   # guest entrance (GUEST_PORT=8081 in app.env), localhost only: `tailscale serve` gives shared guests HTTPS to it (ACCESS.md)
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    mem_limit: 24g
    mem_reservation: 512m
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  # every TV app from the newest release (Fire TV / Android TV, the Zidoo's build, evsiu Home), checksums verified, served by the app
  # above; the installed apps offer the update from there (Edison, 21 Dec 2026: from now on, with every release)
  apk-fetch:
    image: evsiu-cinema:local
    pull_policy: never
    container_name: evsiu-apk-fetch
    restart: unless-stopped
    user: "568:568"
    entrypoint: ["node", "/app/setup/dist/cli.js", "fetch-apk", "--loop"]
    environment:
      GITHUB_RELEASE_REPO: evsiu/evsiu-cinema
      APK_RELEASE_TAGS: latest
      APK_ANONYMOUS: "on"      # a private repository later: GITHUB_RELEASE_TOKEN, a read-only key
      APK_FETCH_INTERVAL: 3h
      APK_DIR: /apk
    volumes:
      - /mnt/apps/appdata/evsiu-cinema/apk:/apk
    healthcheck:
      test: ["CMD", "node", "/app/setup/dist/cli.js", "fetch-apk", "--check"]
      interval: 5m
      timeout: 10s
      retries: 3
      start_period: 10m
    mem_limit: 256m
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
COMPOSE_EOF
in_use() { ss -Hltn "sport = :$1" | grep -q . ; }
current=$(docker inspect -f '{{range $p, $b := .HostConfig.PortBindings}}{{(index $b 0).HostPort}}{{end}}' evsiu-cinema 2>/dev/null || true)
for p in $current 8473 8474 8475 8490 9473; do
  if [ "$p" = "$current" ] || ! in_use "$p"; then PORT=$p; break; fi
done
[ -n "$PORT" ] || die "no free port among 8473-8475, 8490, 9473"
echo "host port: $PORT"
payload=$(python3 - "$COMPOSE" "$APP" "$PORT" "$VERSION" "$NAS_IP" "$LAN_CIDRS" <<'PY'
import json, sys
import os, re
text = open(sys.argv[1]).read().replace("__EVSIU_PORT__", sys.argv[3]).replace("__EVSIU_VERSION__", sys.argv[4]).replace("__NAS_IP__", sys.argv[5]).replace("__LAN_CIDRS__", sys.argv[6])
# the on-demand mount only exists after ondemand-install.sh; without it, drop the binds (rslave needs a live shared mount)
if not os.path.ismount("/mnt/apps/appdata/evsiu-ondemand/mount"):
    text = re.sub(r"\n\s*- type: bind[^\n]*\n(?:\s{8,}[^\n]*\n)*?\s*propagation: rslave", "", text)
    text = re.sub(r"\n\s*- /mnt/apps/appdata/evsiu-ondemand/rclone-cache[^\n]*", "", text)
text = re.sub(r'-\s*"\d+:8080"', '- "%s:8080"' % sys.argv[3], text)   # older source tarballs hard-coded 8190
print(json.dumps({"compose": text, "name": sys.argv[2]}))
PY
)
compose_json=$(printf '%s' "$payload" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["compose"]))')  # via stdin: a huge argv trips TrueNAS's argv guard
if midclt call app.query "[[\"name\",\"=\",\"$APP\"]]" | grep -q "\"name\": *\"$APP\""; then
  # the compose text goes through the Python API client's stdin, not midclt's argv (the NAS kills a call with a huge argv)
  printf '%s' "$compose_json" | python3 -c 'import json,sys
from truenas_api_client import Client
with Client() as c:
    c.call("app.update", sys.argv[1], {"custom_compose_config_string": json.load(sys.stdin)}, job=True)' "$APP" > /dev/null
  midclt call -j app.redeploy "$APP" > /dev/null || true
  echo "app updated"
else
  if ! midclt call -j app.create "{\"app_name\": \"$APP\", \"custom_app\": true, \"custom_compose_config_string\": $compose_json}" > /dev/null 2>"$BASE/create.err"; then
    echo "--- why Docker refused (from /var/log/app_lifecycle.log) ---"
    tail -n 1 /var/log/app_lifecycle.log | sed 's/\\n/\n/g' | grep -E 'Error|error|invalid|denied|failed' | cut -c1-500
    die "app create failed"
  fi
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
evsiu Media is running:   http://$NAS_IP:$PORT
Next (Claude walks you through it): NPM proxy host media.evsiu.com → $NAS_IP:$PORT,
AdGuard rewrite media.evsiu.com → $NAS_IP, Cloudflare tunnel hostname (UI only, video blocked).
EOF

#!/usr/bin/env bash
# Installs ClamAV + the sweep (run as root on TrueNAS). Idempotent. Virus definitions are fetched through the VPN proxy.
set -euo pipefail
# this NAS's LAN address: NAS_IP from the environment, else evsiu-cinema's app.env (never in git), else the default route's
ENVF=${ENVF:-/mnt/apps/appdata/evsiu-cinema/app.env}
NAS_IP=${NAS_IP:-$(sed -n 's/^NAS_IP=//p' "$ENVF" 2>/dev/null | tail -1 || true)}
[ -n "$NAS_IP" ] || NAS_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
[ -n "$NAS_IP" ] || { echo "set NAS_IP=<this NAS's LAN address> in $ENVF" >&2; exit 1; }
D=/mnt/apps/appdata/clamav
mkdir -p "$D"/{db,state,quarantine}
chmod 700 "$D/quarantine"
cat > "$D/freshclam.conf" <<CONF
DatabaseDirectory /var/lib/clamav
DatabaseMirror database.clamav.net
HTTPProxyServer $NAS_IP
HTTPProxyPort 8899
Checks 12
Foreground yes
CONF
cp "$(dirname "$0")/clam-sweep.sh" "$D/clam-sweep.sh"; chmod 755 "$D/clam-sweep.sh"
docker rm -f clamav clam-sweep >/dev/null 2>&1 || true
docker run -d --name clamav --restart unless-stopped \
  -v "$D/db:/var/lib/clamav" -v "$D/freshclam.conf:/etc/clamav/freshclam.conf:ro" \
  -v /mnt/tank/media:/scan -v "$D/quarantine:/quarantine" \
  -e CLAMAV_NO_FRESHCLAMD=false --memory 3g clamav/clamav:stable >/dev/null
docker run -d --name clam-sweep --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$D/clam-sweep.sh:/clam-sweep.sh:ro" -v "$D/state:/state" \
  -e NTFY="http://$NAS_IP:8097/vpn-guard" \
  --entrypoint /bin/sh docker:27-cli /clam-sweep.sh >/dev/null
echo "clamav started (first start downloads ~300 MB of signatures, 2-5 min); sweep logs: docker logs clam-sweep"

#!/usr/bin/env bash
# Installs/updates the vpn-guard container (run as root on TrueNAS). Idempotent.
set -euo pipefail
# this NAS's LAN address: NAS_IP from the environment, else evsiu-cinema's app.env (never in git), else the default route's
ENVF=${ENVF:-/mnt/apps/appdata/evsiu-cinema/app.env}
NAS_IP=${NAS_IP:-$(sed -n 's/^NAS_IP=//p' "$ENVF" 2>/dev/null | tail -1 || true)}
[ -n "$NAS_IP" ] || NAS_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
[ -n "$NAS_IP" ] || { echo "set NAS_IP=<this NAS's LAN address> in $ENVF" >&2; exit 1; }
D=/mnt/apps/appdata/vpn-guard
mkdir -p "$D/state"
cp "$(dirname "$0")/vpn-guard.sh" "$D/vpn-guard.sh"; chmod 755 "$D/vpn-guard.sh"
docker rm -f vpn-guard >/dev/null 2>&1 || true
docker run -d --name vpn-guard --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$D/vpn-guard.sh:/vpn-guard.sh:ro" -v "$D/state:/state" \
  -e NTFY="http://$NAS_IP:8097/vpn-guard" \
  --entrypoint /bin/sh docker:27-cli /vpn-guard.sh
docker logs --tail 5 vpn-guard

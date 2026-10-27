#!/usr/bin/env bash
# Installs/updates the vpn-guard container (run as root on TrueNAS). Idempotent.
set -euo pipefail
D=/mnt/apps/appdata/vpn-guard
mkdir -p "$D/state"
cp "$(dirname "$0")/vpn-guard.sh" "$D/vpn-guard.sh"; chmod 755 "$D/vpn-guard.sh"
docker rm -f vpn-guard >/dev/null 2>&1 || true
docker run -d --name vpn-guard --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock -v "$D/vpn-guard.sh:/vpn-guard.sh:ro" -v "$D/state:/state" \
  --entrypoint /bin/sh docker:27-cli /vpn-guard.sh
docker logs --tail 5 vpn-guard

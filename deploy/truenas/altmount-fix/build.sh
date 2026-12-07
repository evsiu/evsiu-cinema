#!/bin/bash
# Build evsiu/altmount:v0.4.0-evsiu.1 on the NAS (changes no running service). Run as root: sudo bash build.sh
# Then point the evsiu-ondemand app's altmount service at that image (pull_policy: never) through the middleware client;
# `midclt call app.update` refuses a JSON argument that large ("sudo: argv mismatch"), python's truenas_api_client does not:
#   python3 -c 'import json; from truenas_api_client import Client; c=Client(); cfg=c.call("app.config","evsiu-ondemand"); \
#     cfg["services"]["altmount"].update(image="evsiu/altmount:v0.4.0-evsiu.1", pull_policy="never"); \
#     c.call("app.update","evsiu-ondemand",{"custom_compose_config":cfg},job=True)'
# Keep the old config (app.config output) to roll back the same way.
set -euo pipefail
W=/mnt/apps/appdata/evsiu-ondemand/altmount-build
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$W" && cd "$W"
rm -rf src && git clone -q --depth 1 --branch v0.4.0 https://github.com/kipsilabs/altmount.git src
cp "$HERE/Dockerfile" src/Dockerfile.evsiu
cd src
docker build -f Dockerfile.evsiu -t evsiu/altmount:v0.4.0-evsiu.1 .
docker run --rm -v "$W/src:/app" -w /app golang:1.27-bookworm bash -c \
  'apt-get update -qq >/dev/null && apt-get install -y -qq libsqlite3-dev >/dev/null; mkdir -p frontend/dist; go get github.com/javi11/nntppool/v5@v5.0.2 >/dev/null 2>&1; go mod tidy >/dev/null 2>&1; CGO_ENABLED=1 go test -count=1 ./internal/usenet/... ./internal/importer/... ./internal/nzbfilesystem/... 2>&1 | grep -E "^(ok|FAIL|---)"'

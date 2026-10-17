#!/usr/bin/env bash
# restart the mock BFF used by scripts/keydiag.mjs
pgrep -af 'server/dis[t]/index' | awk '{print $1}' | xargs -r kill
sleep 0.5
MODE=mock PORT=4340 HOST=127.0.0.1 WEB_DIR=dist/web NODE_ENV=production LOG_LEVEL=warn setsid nohup node server/dist/index.js >/dev/null 2>&1 &
disown
for i in $(seq 1 40); do curl -sf http://127.0.0.1:4340/healthz >/dev/null && exit 0; sleep 0.25; done
exit 1

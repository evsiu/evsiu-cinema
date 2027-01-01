#!/usr/bin/env bash
# The automatic updater for real: real Docker, the real updater container (docker:<cli> image, busybox sh + wget),
# real compose builds and health checks, against a small stand-in app and a stand-in GitHub (a local release API and
# a local git origin), so it runs anywhere Docker runs (CI on every release and PR touching deploy/home, or a test box).
#   tests/updates-e2e/run.sh [workdir]     (needs: docker with compose, git, python3, curl)
#   FROM_UPDATER=FILE run.sh [workdir]     the installed v1.0.0 runs FILE (a released updater.sh, e.g. v0.18.4's) and
#                                          updates to a release carrying this checkout's updater: checks 1, 2 and 7 only
#   FROM_UPDATER_KEY=1                     ...with a GitHub key saved on Settings › Setup that the app image isn't shared
#                                          with (a friend's key): shows what the old updater does with it, removes it the
#                                          way Setup's Remove does, updates with Update now, saves it again, then Update now
#                                          and the automatic run each reach a newer release with the key and no command
# Checks, in order: a fresh install sees "update available"; "Update now" (the Settings button's request file) installs
# it by building locally (no key), keeps the old build, and the updater reloads its own new script; the automatic run
# waits while someone is watching, then installs in the window; an update that won't turn healthy rolls back by itself;
# a copy gone private with no key says "Updates need your GitHub key"; a friend's key that the app image isn't shared
# with still updates (built here); an update cut off half way through switching over is finished by the updater that comes back.
set -euo pipefail
SRC=$(cd "$(dirname "$0")/../.." && pwd)
W=${1:-$(mktemp -d /tmp/evsiu-upd-e2e.XXXXXX)}
mkdir -p "$W"
W=$(cd "$W" && pwd)
REPO=evsiu-updates-e2e/nonexistent-$RANDOM   # nobody's image on ghcr: the pull is refused like a private image without a key
PORT=${API_PORT:-18765}
CLI=${DOCKER_CLI_TAG:-$(grep -E '^DOCKER_CLI_TAG=' "$SRC/deploy/.env.example" | cut -d= -f2 | sed 's/[[:space:]].*//')}
pass=0
ok() { pass=$((pass + 1)); echo "  ✓ $*"; }
fail() { echo "  ✗ $*"; echo "---- containers"; docker ps -a --format '{{.Names}} {{.Status}} {{.CreatedAt}}' || true
  echo "---- updater processes"; docker top evsiu-updater 2>&1 || true
  echo "---- updater log"; docker logs --tail 80 evsiu-updater 2>&1 || true; echo "---- status"; cat "$W/status/status.json" 2>/dev/null; exit 1; }
st() { python3 -c "import json,sys; d=json.load(open('$W/status/status.json')); v=d; [v:=(v or {}).get(k) for k in sys.argv[1].split('.')]; print(v if v is not None else '')" "$1" 2>/dev/null || true; }
is() { [ "$(st "$1")" = "$2" ]; }
wait_for() { # wait_for SECONDS DESCRIPTION CMD...
  local t=$1 d=$2; shift 2
  for _ in $(seq 1 "$t"); do if "$@" >/dev/null 2>&1; then return 0; fi; sleep 1; done
  fail "timed out after ${t}s: $d"
}
cleanup() {
  (cd "$W/evsiu/deploy/home" 2>/dev/null && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  docker rm -f evsiu-cinema evsiu-updater evsiu-updater-watch evsiu-updater-recreate >/dev/null 2>&1 || true
  docker rm -f evsiu-e2e-oldtool >/dev/null 2>&1 || true
  docker rmi evsiu-e2e-oldtool:1 evsiu-cinema:local evsiu-cinema:prev >/dev/null 2>&1 || true
  [ -n "${API_PID:-}" ] && kill "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT
cleanup
echo "Docker $(docker version --format '{{.Server.Version}}'), compose $(docker compose version --short), updater image docker:$CLI"

# ---- the stand-in releases: v1.0.0 (installed), v1.1.0 (good, and a changed updater.sh), v1.2.0 (never turns healthy)
rm -rf "$W/work" "$W/origin.git" "$W/evsiu" "$W/status" "$W/api" "$W/appdata" "$W/private" "$W/oldtool"
mkdir -p "$W/work/deploy/home" "$W/work/app" "$W/status" "$W/appdata" "$W/api/repos/$REPO/releases"
cp "${FROM_UPDATER:-$SRC/deploy/home/updater.sh}" "$W/work/deploy/home/updater.sh"
echo "JELLYFIN_TAG=1.0" > "$W/work/deploy/.env.example"
cat > "$W/work/app/Dockerfile" <<'D'
FROM busybox:1.37
COPY version bad /
# prints a play request (like the real app's log) while someone "watches"; never healthy in a bad release
CMD ["sh", "-c", "[ -s /bad ] || touch /tmp/ok; while true; do [ -f /data/playing ] && echo 'GET /api/stream/e2e/master.m3u8'; sleep 1; done"]
HEALTHCHECK --interval=2s --timeout=2s --retries=3 CMD test -f /tmp/ok
D
cat > "$W/work/deploy/home/compose.yml" <<'C'
name: evsiu
services:
  app:
    build: { context: ../../app }
    image: ${EVSIU_IMAGE}
    container_name: evsiu-cinema
    volumes: ["${E2E_DIR}/appdata:/data"]
  # dropped by v1.1.0
  oldtool:
    image: evsiu-e2e-oldtool:1
    container_name: evsiu-e2e-oldtool
    command: ["sleep", "100000"]
    init: true
    volumes: ["${E2E_DIR}/oldtool:/config"]
  updater:
    image: docker:${DOCKER_CLI_TAG}
    container_name: evsiu-updater
    network_mode: host
    working_dir: ${EVSIU_BUNDLE}/deploy/home
    entrypoint: ["/bin/sh", "${EVSIU_BUNDLE}/deploy/home/updater.sh"]
    environment:
      GITHUB_RELEASE_REPO: ${GITHUB_RELEASE_REPO}
      GITHUB_API: ${GITHUB_API}
      GITHUB_TOKEN: ${GITHUB_TOKEN:-}
      UPDATE_HOUR: ${UPDATE_HOUR}
      UPDATE_EVERY_H: "1000"
      TICK_S: "2"
      HEALTH_TIMEOUT: "40"
      EVSIU_BUNDLE: ${EVSIU_BUNDLE}
      STATUS_DIR: /status
      TZ: UTC
      # the checkout belongs to the CI user, the updater is root: let git use it (a real install is root's own)
      GIT_CONFIG_COUNT: "1"
      GIT_CONFIG_KEY_0: safe.directory
      GIT_CONFIG_VALUE_0: "*"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ${EVSIU_BUNDLE}:${EVSIU_BUNDLE}
      - ${E2E_DIR}/origin.git:${E2E_DIR}/origin.git
      - ${E2E_DIR}/status:/status
  updater-watch:
    image: docker:${DOCKER_CLI_TAG}
    container_name: evsiu-updater-watch
    working_dir: ${EVSIU_BUNDLE}/deploy/home
    # the home stack's watch, at a 5 s beat
    entrypoint: ["/bin/sh", "-c", "up() { [ \"$$(docker inspect -f '{{.State.Running}}' evsiu-updater 2>/dev/null)\" = true ]; }; while sleep 5; do up || { sleep 3; up; } || { echo \"$$(date '+%F %H:%M') updater not running: starting it\"; docker compose up -d updater; }; done"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ${EVSIU_BUNDLE}:${EVSIU_BUNDLE}
      - ${E2E_DIR}/origin.git:${E2E_DIR}/origin.git
C
g() { git -C "$W/work" -c user.name=e2e -c user.email=e2e@e2e -c core.hooksPath=/dev/null "$@"; }
g init -q
rel() { echo "$1" > "$W/work/app/version"; : > "$W/work/app/bad"; [ "${2:-}" = bad ] && echo bad > "$W/work/app/bad"; g add -A; g commit -qm "$1"; g tag "$1"; }
rel v1.0.0
{ cat "$SRC/deploy/home/updater.sh"; echo "# v1.1.0 changed the updater"; } > "$W/work/deploy/home/updater.sh"; echo "JELLYFIN_TAG=1.1" > "$W/work/deploy/.env.example"
# v1.1.0 no longer has oldtool
sed -i '/^  # dropped by v1.1.0$/,/^    volumes: .*oldtool/d' "$W/work/deploy/home/compose.yml"
if grep -q oldtool "$W/work/deploy/home/compose.yml"; then fail "oldtool is still in v1.1.0's compose file"; fi
echo "oldtool evsiu-e2e-oldtool nobody used it" > "$W/work/deploy/home/retired.txt"
rel v1.1.0
rel v1.2.0 bad
rel v1.3.0
rel v1.4.0
rel v1.5.0
rel v1.6.0
git init -q --bare "$W/origin.git"
g push -q "$W/origin.git" HEAD:refs/heads/main --tags
git clone -q -c advice.detachedHead=false --branch v1.0.0 "$W/origin.git" "$W/evsiu"
# the updater runs as root in its container and git refuses a checkout another user owns
git config --global --get-all safe.directory | grep -qx '\*' || git config --global --add safe.directory '*'

# ---- the stand-in GitHub API (a folder of answers: a missing file = 404, like a private repo without a key)
latest() { if [ -n "$1" ]; then echo "{\"tag_name\": \"$1\"}" > "$W/api/repos/$REPO/releases/latest"; echo '{}' > "$W/api/repos/$REPO/index.html"; else rm -f "$W/api/repos/$REPO/releases/latest" "$W/api/repos/$REPO/index.html"; fi; }
latest v1.1.0
# /repos/R (no slash) must answer like GitHub: python's server redirects folders, so serve it as a file too
(cd "$W/api" && exec python3 -c "
import http.server, os
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        p = self.translate_path(self.path)
        # a private copy ($W/private): only a request carrying a key sees it, like GitHub
        if os.path.exists('$W/private') and not self.headers.get('Authorization'): self.send_response(404); self.end_headers(); self.wfile.write(b'{}'); return
        if os.path.isdir(p): p = os.path.join(p, 'index.html')
        if not os.path.isfile(p): self.send_response(404); self.end_headers(); self.wfile.write(b'{}'); return
        b = open(p, 'rb').read(); self.send_response(200); self.send_header('content-type', 'application/json'); self.end_headers(); self.wfile.write(b)
http.server.ThreadingHTTPServer(('127.0.0.1', $PORT), H).serve_forever()
") & API_PID=$!
wait_for 10 "stand-in GitHub API" curl -fsS "http://127.0.0.1:$PORT/repos/$REPO/releases/latest"

H=$W/evsiu/deploy/home
far=$(( ($(date -u +%H | sed 's/^0//') + 12) % 24 ))
cat > "$H/.env" <<E
EVSIU_IMAGE=evsiu-cinema:local
EVSIU_VERSION=v1.0.0
JELLYFIN_TAG=1.0
EVSIU_BUNDLE=$W/evsiu
E2E_DIR=$W
DOCKER_CLI_TAG=$CLI
GITHUB_RELEASE_REPO=$REPO
GITHUB_API=http://127.0.0.1:$PORT
UPDATE_HOUR=$far
E
envset() { sed -i "s|^$1=.*|$1=$2|" "$H/.env"; }
dc() { (cd "$H" && docker compose "$@"); }
app_version() { docker exec evsiu-cinema cat /version; }
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' evsiu-cinema)" = healthy ]; }
# the app container really runs VERSION (status.json's "current" follows .env, which changes a moment before the switch)
app_is() { [ "$(docker exec evsiu-cinema cat /version 2>/dev/null)" = "$1" ]; }

# a friend's key: GitHub takes it (the stand-in answers anyone), the registry refuses it for this image
[ -z "${FROM_UPDATER_KEY:-}" ] || echo "ghp_e2e_friend_key_the_image_is_not_shared_with_" > "$W/status/github-key"
echo "1. Fresh install of v1.0.0 (built here, ${FROM_UPDATER_KEY:+with a friend GitHub key, }${FROM_UPDATER:+updater from $FROM_UPDATER, }no image access)"
dc build -q app
echo 'FROM busybox:1.37' | docker build -q -t evsiu-e2e-oldtool:1 - > /dev/null
mkdir -p "$W/oldtool" && echo mine > "$W/oldtool/kept"
dc up -d
[ "$(docker inspect -f '{{.State.Running}}' evsiu-e2e-oldtool)" = true ] || fail "oldtool isn't running in v1.0.0"
wait_for 60 "v1.0.0 healthy" healthy
[ "$(app_version)" = v1.0.0 ] && ok "v1.0.0 running" || fail "wrong version $(app_version)"
wait_for 60 "the updater's first look" is latest v1.1.0
[ "$(st current)" = v1.0.0 ] && ok "update available: v1.1.0 (Settings shows it)" || fail "current=$(st current)"
[ "$(docker inspect -f '{{.State.Health.Status}}' evsiu-cinema)" = healthy ] && [ "$(app_version)" = v1.0.0 ] && ok "outside the install window: nothing installed by itself"

if [ -n "${FROM_UPDATER_KEY:-}" ]; then
  echo "1b. Update now with the friend's key, on the released updater"
  date +%s > "$W/status/now"
  wait_for 120 "the old updater answers" sh -c "[ ! -e '$W/status/now' ] && grep -q '\"last\":{' '$W/status/status.json'"
  sleep 3
  echo "  old updater: current=$(st current), last ok=$(st last.ok), detail=$(st last.detail)"
  if [ "$(st current)" = v1.1.0 ]; then ok "the released updater updated with the key by itself"
  else ok "the released updater can't update with this key (stays on $(st current)): removing it on Setup"; rm -f "$W/status/github-key"; fi
fi
echo "2. Update now (Settings › Setup)"
upd_id=$(docker inspect -f '{{.Id}}' evsiu-updater)
# 1b may already have installed v1.1.0 with the key: then this request comes while the helper is still bringing the
# updater's container up to date, waits for the new updater, and must install nothing a second time
already=; [ "$(st current)" = v1.1.0 ] && already=1 && app_id=$(docker inspect -f '{{.Id}}' evsiu-cinema) && last_at=$(st last.at)
date +%s > "$W/status/now"
wait_for 300 "v1.1.0 installed" is current v1.1.0
wait_for 60 "v1.1.0 healthy" healthy
[ "$(app_version)" = v1.1.0 ] && ok "Update now installed v1.1.0 (built here$([ -s "$W/status/github-key" ] && echo ' with a friend GitHub key'))" || fail "app is $(app_version)"
# the updater leaves the request alone while its helper runs (that's how an install isn't cut off): up to the helper's
# few seconds plus the new updater's first minute
wait_for 150 "request picked up" sh -c "[ ! -e '$W/status/now' ]"
ok "request picked up"
if [ -n "$already" ]; then
  sleep 10
  [ "$(docker inspect -f '{{.Id}}' evsiu-cinema)" = "$app_id" ] && [ "$(st last.at)" = "$last_at" ] && ok "a request left from just after an update installs nothing again" || fail "the app was installed a second time"
fi
docker image inspect evsiu-cinema:prev >/dev/null && ok "old build kept as evsiu-cinema:prev"
grep -q '^JELLYFIN_TAG=1.1' "$H/.env" && ok "service versions moved to the release's" || fail "JELLYFIN_TAG not moved"
[ "$(git -C "$W/evsiu" describe --tags --exact-match)" = v1.1.0 ] && ok "files on v1.1.0"
# either compose brought the updater's container up to date (a new container, via the helper) or the running loop
# reloaded its new script: both end with the v1.1.0 updater running
upd_running() { [ "$(docker inspect -f '{{.State.Running}}' evsiu-updater 2>/dev/null)" = true ]; }
upd_new() { [ "$(docker inspect -f '{{.Id}}' evsiu-updater 2>/dev/null)" != "$upd_id" ]; }
reloaded() { upd_running && { upd_new || docker logs evsiu-updater 2>&1 | grep -q 'updater changed: restarting it'; }; }
# the helper that brings the updater's container up to date runs a few seconds after the install: let it finish
helper_done() { [ -z "$(docker ps -aq --filter name=^evsiu-updater-recreate$)" ]; }
sleep 5
wait_for 90 "the updater's helper finishes" helper_done
wait_for 60 "updater runs the new script" reloaded
if upd_new; then ok "updater running the v1.1.0 script (container brought up to date)"; else ok "updater running the v1.1.0 script (reloaded itself)"; fi
if docker ps -a --format '{{.Names}}' | grep -q '_evsiu-updater$'; then fail "a half-made updater container was left behind"; fi
ok "no half-made updater container left"
if docker inspect evsiu-e2e-oldtool > /dev/null 2>&1; then fail "a program v1.1.0 dropped still has its container"; fi
ok "the program v1.1.0 dropped is stopped and removed"
wait_for 90 "the dropped program's image is deleted" sh -c "! docker image inspect evsiu-e2e-oldtool:1"
[ "$(cat "$W/oldtool/kept")" = mine ] && ok "its image is deleted too, its data folder is still there" || fail "the dropped program's data folder was touched"

step7() {
  echo "7. A friend's GitHub key the app image isn't shared with: still updates (built here), no false alarm"
  echo "ghp_e2e_friend_key_the_image_is_not_shared_with_" > "$W/status/github-key"
  latest v1.3.0
  date +%s > "$W/status/now"
  wait_for 300 "v1.3.0 installed with the key" is current v1.3.0
  wait_for 120 "v1.3.0 running" app_is v1.3.0
  wait_for 60 "v1.3.0 healthy" healthy
  [ "$(app_version)" = v1.3.0 ] && ok "installed v1.3.0 with the friend's key (built here)" || fail "app is $(app_version)"
  is last.ok True && ok "Settings: last update ok" || fail "last=$(st last.detail)"
  docker logs evsiu-updater 2>&1 | grep "isn't shared with this GitHub key" >/dev/null && ok "log says why it built here" || fail "log does not say why"
}
step8() {
  echo "8. The copy goes private; the automatic run, with the key: installs the next release in the window, no command"
  touch "$W/private"
  # the last install's helper brings the updater's container up to date a few seconds after it: let it finish first
  sleep 5
  wait_for 90 "the updater's helper finishes" helper_done
  latest v1.4.0
  envset UPDATE_HOUR "$(date -u +%H | sed 's/^0//')"
  dc up -d updater
  wait_for 600 "v1.4.0 installed by the automatic run" is current v1.4.0
  wait_for 120 "v1.4.0 running" app_is v1.4.0
  wait_for 60 "v1.4.0 healthy" healthy
  [ "$(app_version)" = v1.4.0 ] && ok "automatic run installed v1.4.0 with the friend's key" || fail "app is $(app_version)"
  [ -s "$W/status/github-key" ] && ok "the key is still saved" || fail "key gone"
  echo "9. Private, with the key: Update now installs the next release too"
  latest v1.5.0
  date +%s > "$W/status/now"
  wait_for 300 "v1.5.0 installed (private, key)" is current v1.5.0
  wait_for 120 "v1.5.0 running" app_is v1.5.0
  wait_for 60 "v1.5.0 healthy" healthy
  [ "$(app_version)" = v1.5.0 ] && ok "private copy: Update now installed v1.5.0 with the key" || fail "app is $(app_version)"
  echo "10. Private, the key removed on Setup: says a key is needed, nothing breaks"
  rm -f "$W/status/github-key"
  date +%s > "$W/status/now"
  wait_for 60 "says a key is needed" is last.detail "Updates need your GitHub key (SELF-HOSTING.md)"
  ok "Settings says: Updates need your GitHub key"
  [ "$(app_version)" = v1.5.0 ] && healthy && ok "still running v1.5.0"
  rm -f "$W/private"
}
step11() {
  echo "11. The updater is stopped half way through switching over (a power cut, Docker restarting): the update still finishes"
  latest v1.6.0
  before=$(docker inspect -f '{{.Id}}' evsiu-cinema)
  date +%s > "$W/status/now"
  # .env names the new version just before the containers are replaced; the old app takes 10 s to stop, so 3 s later is half way
  wait_for 300 "v1.6.0 starts switching over" grep -q '^EVSIU_VERSION=v1.6.0' "$H/.env"
  sleep 3
  docker kill evsiu-updater > /dev/null
  if app_is v1.6.0; then fail "the update was already done: nothing was cut off"; fi
  [ -z "$(docker ps -q --no-trunc --filter "id=$before")" ] || wait_for 30 "the old app is stopped" sh -c "[ -z \"\$(docker ps -q --no-trunc --filter id=$before)\" ]"
  ok "cut off half way: the app is stopped"
  wait_for 240 "v1.6.0 running after the cut" app_is v1.6.0
  wait_for 60 "v1.6.0 healthy" healthy
  ok "the updater came back and finished v1.6.0 by itself"
  wait_for 60 "Settings: last update ok" is last.to v1.6.0
  is last.ok True && ok "Settings: last update ok" || fail "last=$(st last.detail)"
  if docker ps -a --format '{{.Names}}' | grep -qE '_evsiu-(cinema|updater)$'; then fail "a half-made container was left behind"; fi
  ok "no half-made container left"
}
if [ -n "${FROM_UPDATER:-}" ]; then
  # an already-installed updater may still be the old container (helper recreate) or reloaded: either runs the new script
  step7; step8; step11; echo "All $pass checks passed (from $FROM_UPDATER)."; exit 0
fi

echo "3. Automatic run while someone is watching, then after"
latest v1.2.0
touch "$W/appdata/playing"
envset UPDATE_HOUR "$(date -u +%H | sed 's/^0//')"
dc up -d updater
wait_for 120 "updater waits for the viewer" sh -c "docker logs evsiu-updater 2>&1 | grep -q 'someone is watching'"
[ "$(app_version)" = v1.1.0 ] && ok "in the install window but someone is watching: waits" || fail "installed during a play"
rm -f "$W/appdata/playing"
echo "  (waiting for 2 quiet minutes, then the install, then the health check)"
wait_for 420 "automatic run tries v1.2.0" sh -c "docker logs evsiu-updater 2>&1 | grep -q 'installing v1.2.0'"
ok "nobody watching: the automatic run installs v1.2.0"

echo "4. v1.2.0 never turns healthy: rolls back by itself"
wait_for 180 "rolled back" is last.detail "rolled back: not healthy"
wait_for 60 "v1.1.0 healthy again" healthy
[ "$(app_version)" = v1.1.0 ] && ok "back on v1.1.0, healthy" || fail "app is $(app_version)"
[ "$(st current)" = v1.1.0 ] && ok "Settings says why: $(st last.detail)"
grep -q '^EVSIU_VERSION=v1.1.0' "$H/.env" && grep -q '^JELLYFIN_TAG=1.1' "$H/.env" && ok ".env back on v1.1.0"
[ "$(git -C "$W/evsiu" describe --tags --exact-match)" = v1.1.0 ] && ok "files back on v1.1.0"

echo "5. The copy goes private, no key"
latest ""
date +%s > "$W/status/now"
wait_for 60 "says a key is needed" is last.detail "Updates need your GitHub key (SELF-HOSTING.md)"
ok "Settings says: Updates need your GitHub key"
[ "$(app_version)" = v1.1.0 ] && healthy && ok "still running v1.1.0"

echo "6. The updater stops (a crash, or an older updater that stopped itself): the watch starts it again"
docker stop evsiu-updater >/dev/null
wait_for 60 "watch restarts the updater" upd_running
ok "updater running again"

step7
step8
step11
echo "All $pass checks passed."

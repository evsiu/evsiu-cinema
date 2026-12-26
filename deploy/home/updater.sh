#!/bin/sh
# evsiu Media automatic updates (the "updater" container; POSIX sh, also runs on the host for `verify`).
#
# Only tagged releases (GitHub "latest release", never a branch or a commit) are installed, and only when the app
# image carries a valid Sigstore signature made by this repo's docker.yml workflow for a v* tag. Then:
#   bundle → the release tag (git), app → the image digest (pinned in .env), every other service → the versions that
#   release lists (deploy/.env.example *_TAG / *_IMAGE), stack recreated, app and services must turn healthy in 3 min,
#   else everything goes back to the previous tag, digest and service versions by itself. Your .env and data folder
#   are never touched except EVSIU_IMAGE / EVSIU_VERSION and the *_TAG / *_IMAGE lines (KEEP_TAGS=KEY,KEY in .env
#   keeps your own value for those keys).
#   updater.sh             loop: check every UPDATE_EVERY_H hours, install from UPDATE_HOUR (local time) for
#                          UPDATE_WINDOW_H hours, once nobody is watching
#   updater.sh now         check and install right away
#   updater.sh check       one automatic check (install only in the install window, nobody watching, updates on)
#   updater.sh rollback    back to the version before the last update
#   updater.sh finish      connect the services for the installed version (the loop does it once per version by itself)
#   updater.sh verify REF  exit 0 if REF (repo@sha256:…) is signed by the release workflow
# Off: Settings > Setup > Automatic updates (writes $STATUS_DIR/auto), or AUTO_UPDATE=off in .env.
set -eu

REPO=${GITHUB_RELEASE_REPO:-evsiu/evsiu-cinema}
API=${GITHUB_API:-https://api.github.com}
IMAGE=ghcr.io/$REPO
STATUS_DIR=${STATUS_DIR:-/status}
COSIGN=${COSIGN_TAG:-v2.4.1}
EVERY_H=${UPDATE_EVERY_H:-6}
HOUR=${UPDATE_HOUR:-4}
WINDOW_H=${UPDATE_WINDOW_H:-4}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}
SKIP_SETUP=qbittorrent,cleanuparr,maintainerr
ENVF=.env

# a private repository: the GitHub key signs the release check, git and the registry; a public one needs none.
# The key typed on Settings > Setup ($STATUS_DIR/github-key, read before every check) wins over GITHUB_TOKEN in .env.
load_token() {
  TOKEN=${GITHUB_TOKEN:-}
  if [ -s "$STATUS_DIR/github-key" ]; then TOKEN=$(tr -d ' \r\n' < "$STATUS_DIR/github-key"); fi
  # the login lives in the checkout (same path on the host and in this container), so cosign, started through the
  # host's Docker, can read it too. Ignored by git, mode 700.
  if [ -n "$TOKEN" ]; then
    export DOCKER_CONFIG="${EVSIU_BUNDLE:-$(cd ../.. && pwd)}/deploy/home/.docker"
    mkdir -p "$DOCKER_CONFIG" && chmod 700 "$DOCKER_CONFIG"
  fi
}
load_token
gh_git() {
  if [ -n "$TOKEN" ]; then git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$TOKEN" | base64 | tr -d '\n')" "$@"
  else git "$@"; fi
}
registry_login() { [ -z "$TOKEN" ] || printf '%s' "$TOKEN" | docker login ghcr.io -u token --password-stdin > /dev/null 2>&1 || true; }

log() { echo "$(date '+%Y-%m-%d %H:%M') $*"; }
# a value with a $ # quote or space sits in single quotes in .env (install.sh's envq says why)
envget() { grep -E "^$1=" "$ENVF" 2>/dev/null | tail -1 | cut -d= -f2- | sed "/^'.*'\$/{s/^'//;s/'\$//;s/\\\\'/'/g;}" || true; }
envset() {
  if grep -qE "^$1=" "$ENVF"; then sed -i "s|^$1=.*$|$1=$2|" "$ENVF"; else echo "$1=$2" >> "$ENVF"; fi
}

# a value written as is (any character but a newline): passwords can hold | & \\ that a sed replacement would mangle
envput() {
  case $2 in *[\$\#\'\"\`]*|*[[:space:]]*) set -- "$1" "'$(printf '%s' "$2" | sed "s/'/\\\\'/g")'" ;; esac
  k=$1 v=$2 awk 'BEGIN { k = ENVIRON["k"]; v = ENVIRON["v"] } index($0, k "=") == 1 { if (!d) print k "=" v; d = 1; next } { print } END { if (!d) print k "=" v }' "$ENVF" > "$ENVF.new" \
    && cat "$ENVF.new" > "$ENVF" && rm -f "$ENVF.new"
}

# What Settings > Setup shows as a bar while a long job runs: progress-JOB.json (step k of n, a label, and the measured
# share of the step when there is one). Removed when the job ends; the result goes in status.json / *-result.json.
#   progress JOB STEP STEPS LABEL [FRAC]
progress() {
  mkdir -p "$STATUS_DIR"
  printf '{"job":"%s","step":%s,"steps":%s,"label":"%s","frac":%s,"at":%s}\n' "$1" "$2" "$3" "$4" "${5:-null}" "$(($(date +%s) * 1000))" > "$STATUS_DIR/progress-$1.json.tmp" \
    && mv "$STATUS_DIR/progress-$1.json.tmp" "$STATUS_DIR/progress-$1.json"
}
progress_done() { rm -f "$STATUS_DIR/progress-$1.json"; }

# the share of an image pull that is done: layers pulled (or already here) of the layers the image has. Empty: not known yet
pull_frac() {
  awk '/^[0-9a-f]+: / { id = substr($1, 1, length($1) - 1); ids[id] = 1 } /^[0-9a-f]+: (Pull complete|Already exists)/ { id = substr($1, 1, length($1) - 1); d[id] = 1 }
    END { n = 0; for (i in ids) n++; m = 0; for (i in d) m++; if (n) printf "%.3f", m / n }' "$1" 2>/dev/null || true
}
# the share of a build that is done: Dockerfile steps finished (BuildKit's plain log: "#12 [build 3/9] RUN …" … "#12 DONE 4.1s")
# of the steps of every stage seen so far
build_frac() {
  awk 'match($0, /^#[0-9]+ \[[^]]*[0-9]+\/[0-9]+\]/) {
         s = substr($0, RSTART, RLENGTH); id = substr($1, 2)
         sub(/^#[0-9]+ \[/, "", s); sub(/\]$/, "", s)
         k = s; sub(/^.*[^0-9]/, "", k); st = s; sub(/[0-9]+\/[0-9]+$/, "", st)
         tot[st] = k + 0; step[id] = 1
       }
       /^#[0-9]+ (DONE|CACHED)/ { id = substr($1, 2); if (id in step) d[id] = 1 }
       END { t = 0; for (s in tot) t += tot[s]; m = 0; for (i in d) m++; if (t) printf "%.3f", (m > t ? t : m) / t }' "$1" 2>/dev/null || true
}
# the share of a setup run that is done: its "progress k/n" lines (SETUP_PROGRESS=on)
setup_frac() { sed -n 's/^progress \([0-9]*\)\/\([0-9]*\)$/\1 \2/p' "$1" 2>/dev/null | tail -1 | awk '$2 > 0 { printf "%.3f", $1 / $2 }'; }

# watch_run JOB STEP STEPS LABEL FRACFN LOG CMD…: runs CMD with its output in LOG and keeps the bar up to date every 2 s
# (the measured share only ever grows); returns CMD's exit status
watch_run() {
  w_job=$1 w_step=$2 w_steps=$3 w_label=$4 w_fn=$5 w_log=$6
  shift 6
  progress "$w_job" "$w_step" "$w_steps" "$w_label"
  "$@" > "$w_log" 2>&1 < /dev/null &
  w_pid=$!
  w_best=
  while kill -0 "$w_pid" 2> /dev/null; do
    w_f=$("$w_fn" "$w_log")
    if [ -n "$w_f" ]; then
      w_best=$(awk -v a="${w_best:-0}" -v b="$w_f" 'BEGIN { printf "%.3f", (b > a ? b : a) }')
      progress "$w_job" "$w_step" "$w_steps" "$w_label" "$w_best"
    fi
    sleep "${PROGRESS_TICK_S:-2}"
  done
  wait "$w_pid"
}

# Settings > Setup saved a Usenet provider change (provider.env, mode 600): into .env (so updates and installer
# re-runs keep it), then the setup tool brings AltMount in line. The result goes back as provider-result.json.
apply_provider() {
  f=$STATUS_DIR/provider.env
  [ -f "$f" ] || return 0
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    k=${line%%=*}
    case $k in USENET_HOST|USENET_PORT|USENET_USER|USENET_PASS|USENET_CONNECTIONS|USENET_REPLACED_HOST) envput "$k" "${line#*=}"; n=$((n + 1)) ;; esac
  done < "$f"
  rm -f "$f"
  [ "$n" -gt 0 ] || return 0
  log "Usenet provider changed on Settings > Setup: updating AltMount"
  progress provider 2 2 "Updating AltMount"
  if out=$(docker compose --profile setup run --rm -T setup apply --only altmount < /dev/null 2>&1); then
    envput USENET_REPLACED_HOST ""
    ok=true detail="AltMount uses it now"
  else
    ok=false
    detail=$(printf '%s\n' "$out" | grep -iE 'altmount|error|refused' | tail -1 | tr -d '"\\' | cut -c1-140)
    detail="AltMount didn't take it: ${detail:-see docker compose logs altmount}"
  fi
  printf '{"at":%s,"ok":%s,"detail":"%s"}\n' "$(($(date +%s) * 1000))" "$ok" "$detail" > "$STATUS_DIR/provider-result.json"
  progress_done provider
  log "$detail"
}

# Settings > Setup > Storage and speed saved a new plan (storage.env: STORAGE_*/ALTMOUNT_*/HEADSTORE_GB/VFS_CACHE_MAX_GB/
# RCLONE_* lines from shared/storage-plan.ts). Waits until nobody is watching (it restarts the stream services), then
# writes .env, brings AltMount's segment cache in line and recreates rclone and the app. Result: storage-result.json.
apply_storage() {
  f=$STATUS_DIR/storage.env
  [ -f "$f" ] || return 0
  if playing; then return 0; fi
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    k=${line%%=*} v=${line#*=}
    case $k in STORAGE_OPENINGS_GB|STORAGE_RECENT_GB|STORAGE_KEEP_DAYS|ALTMOUNT_SEGCACHE_GB|ALTMOUNT_PIN_GB|HEADSTORE_GB|VFS_CACHE_MAX_GB|RCLONE_STREAMS|RCLONE_MEM_LIMIT) ;; *) continue ;; esac
    case $v in ''|*[!0-9g]*) continue ;; esac
    envput "$k" "$v"; n=$((n + 1))
  done < "$f"
  rm -f "$f"
  [ "$n" -gt 0 ] || return 0
  log "storage plan changed on Settings > Setup: applying it"
  ok=true detail="In use now"
  progress storage 2 4 "Updating AltMount"
  if ! out=$(docker compose --profile setup run --rm -T setup apply --only altmount < /dev/null 2>&1); then
    ok=false
    detail=$(printf '%s\n' "$out" | grep -iE 'altmount|error' | tail -1 | tr -d '"\\' | cut -c1-140)
    detail="AltMount didn't take it: ${detail:-see docker compose logs altmount}"
  fi
  # AltMount reads its segment cache at start; rclone and the app take the new values when recreated
  progress storage 3 4 "Restarting AltMount"
  docker compose restart altmount > /dev/null 2>&1 || true
  progress storage 4 4 "Restarting the streams and the app"
  docker compose up -d rclone app > /dev/null 2>&1 || { ok=false detail="rclone or the app didn't restart: see docker compose ps"; }
  docker compose restart rclone > /dev/null 2>&1 || true
  printf '{"at":%s,"ok":%s,"detail":"%s"}\n' "$(($(date +%s) * 1000))" "$ok" "$detail" > "$STATUS_DIR/storage-result.json"
  progress_done storage
  log "storage plan: $detail"
}

verify() { # keyless Sigstore: the certificate must name this repo's docker.yml at a v* tag
  # a private image: the registry login is handed to cosign read-only
  # keep the image name: `set --` below empties $1 (v0.18.0-0.18.3 lost it whenever a key was set, so every keyed update failed)
  vref=$1
  set --
  # cosign's image runs as a non-root user and the login file sits in a root-owned mode-700 folder: run it as root, or it can't
  # read the login and every keyed update fails its signature check ("open /creds/config.json: permission denied", 16 Dec 2026)
  if [ -n "$TOKEN" ]; then registry_login; set -- -u 0:0 -v "$DOCKER_CONFIG/config.json:/creds/config.json:ro" -e DOCKER_CONFIG=/creds; fi
  docker run --rm "$@" "ghcr.io/sigstore/cosign/cosign:$COSIGN" verify \
    --certificate-identity-regexp "^https://github.com/$REPO/\.github/workflows/docker\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$vref" > /dev/null
}

release_tag() { # release_tag [KEY]
  wget -qO- --header 'Accept: application/vnd.github+json' ${1:+--header "Authorization: token $1"} "$API/repos/$REPO/releases/latest" 2>/dev/null \
    | sed -n 's/.*"tag_name": *"\(v[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)".*/\1/p' | head -1
}
latest_tag() {
  t=$(release_tag "$TOKEN")
  # a key GitHub refuses (expired, typed wrong, invite not accepted yet) must never hide a release a public copy can
  # see: ask again without it (Dec 2026: friends with such a key saw no update at all)
  if [ -z "$t" ] && [ -n "$TOKEN" ]; then
    t=$(release_tag)
    [ -z "$t" ] || log "GitHub refused the key, but this copy is public: updating without it" >&2
  fi
  echo "$t"
}

# the HTTP status GitHub answers for URL (empty: no answer at all)
http_code() {
  wget -S -q -O /dev/null ${TOKEN:+--header "Authorization: token $TOKEN"} "$1" 2>&1 | sed -n 's/.*HTTP\/[0-9.]* \([0-9][0-9][0-9]\).*/\1/p' | tail -1
}

# newer A B: true when version A > B
newer() {
  [ "$1" = "$2" ] && return 1
  [ "$(printf '%s\n%s\n' "${1#v}" "${2#v}" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" = "${1#v}" ]
}

status() { # status current latest [ok from to detail]
  mkdir -p "$STATUS_DIR"
  now=$(($(date +%s) * 1000))
  s_last=$(cat "$STATUS_DIR/last.json" 2>/dev/null || echo null)
  if [ $# -ge 3 ]; then
    s_last=$(printf '{"at":%s,"ok":%s,"from":"%s","to":"%s","detail":"%s"}' "$now" "$3" "$4" "$5" "$6")
    echo "$s_last" > "$STATUS_DIR/last.json"
  fi
  printf '{"current":"%s","latest":"%s","checkedAt":%s,"last":%s}\n' "$1" "$2" "$now" "$s_last" > "$STATUS_DIR/status.json.tmp"
  mv "$STATUS_DIR/status.json.tmp" "$STATUS_DIR/status.json"
}

# the install window: UPDATE_HOUR and the WINDOW_H-1 hours after it (local time), so a film running at 4 AM only delays it
in_window() {
  h=$(date +%H | sed 's/^0//')
  [ $(( (h - HOUR + 24) % 24 )) -lt "$WINDOW_H" ]
}
# someone is watching through the app: video, audio or live TV requests in the app's log over the last 2 minutes
playing() {
  [ "$(docker logs --since 120s evsiu-cinema 2>&1 | grep -cE '/api/(stream|livehls|audiohls|hls)/' || true)" -gt 0 ]
}

auto_on() {
  [ "${AUTO_UPDATE:-on}" != off ] && [ "$(cat "$STATUS_DIR/auto" 2>/dev/null || echo on)" != off ]
}

healthy() {
  i=0
  while [ "$i" -lt "$HEALTH_TIMEOUT" ]; do
    case $(docker inspect -f '{{.State.Health.Status}}' evsiu-cinema 2>/dev/null || echo missing) in
      healthy) return 0 ;;
      unhealthy) return 1 ;;
    esac
    sleep 5; i=$((i + 5))
  done
  return 1
}

# the service versions a release lists (deploy/.env.example), written into .env; KEEP_TAGS keeps the owner's own values
tag_lines() { grep -E '^[A-Z0-9_]+_(TAG|IMAGE)=' "$1" | grep -v '^EVSIU_IMAGE=' | sed -E 's/[[:space:]]+#.*$//'; }
sync_tags() { # sync_tags FILE
  [ -f "$1" ] || return 0
  tag_lines "$1" | while IFS= read -r line; do
    k=${line%%=*}
    case ",${KEEP_TAGS:-}," in *",$k,"*) continue ;; esac
    [ "$(envget "$k")" = "${line#*=}" ] || { envset "$k" "${line#*=}"; log "  $k ${line#*=}"; }
  done
}

# every container of the stack that is meant to run must be running, and healthy where it has a check
stack_ok() {
  i=0
  while [ "$i" -lt "$HEALTH_TIMEOUT" ]; do
    bad=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null | awk '$1 != "setup" && $1 != "apk-fetch" && ($2 != "running" || $3 == "unhealthy" || $3 == "starting") {print $1}')
    [ -z "$bad" ] && return 0
    sleep 5; i=$((i + 5))
  done
  log "not running or not healthy: $(echo $bad)"
  return 1
}

# every service but this one (recreating the updater mid-update would cut it off; it is recreated last)
up_stack() {
  svcs=$(docker compose config --services 2>/dev/null | grep -vx updater | tr '\n' ' ')
  # shellcheck disable=SC2086
  docker compose up -d --remove-orphans $svcs
}

# Where an install is, kept on disk ($STATUS_DIR/installing, one KEY=value per line): a power cut, Docker restarting or this
# container being replaced half way must never leave the app stopped (22 Dec 2026: .env already named the new version, so
# the updater that came back saw nothing to do). resume() reads it.
#   prepare   nothing running has changed yet: put the files and the image name back, the next check starts over
#   switch    .env and the containers are being changed: finish it
#   rollback  going back: finish that
mark() { # mark PHASE TRIES (with install's variables: tag cur ref prev_ref prev_img)
  printf 'phase=%s\ntries=%s\npid=%s\ntag=%s\ncur=%s\nref=%s\nprev_ref=%s\nprev_img=%s\n' "$1" "$2" "$$" "$tag" "$cur" "$ref" "$prev_ref" "$prev_img" > "$STATUS_DIR/installing.tmp" \
    && mv "$STATUS_DIR/installing.tmp" "$STATUS_DIR/installing"
}
unmark() { rm -f "$STATUS_DIR/installing"; }

install() { # install TAG
  tag=$1 ref=
  cur=$(envget EVSIU_VERSION); prev_img=$(envget EVSIU_IMAGE)
  log "installing $tag (from ${cur:-unknown})"
  # 1. the image, checked before anything changes
  # a release is published a few minutes before CI finishes its image: not there yet = try again later, not a failure
  # the bar: 1 checking, 2 downloading (layers) or getting the release, 3 its signature or the build (steps), 4 switching over,
  # 5 starting up (no share to measure: it waits for the health checks), 6 connecting the services
  registry_login
  build=0
  if ! watch_run update 2 6 "Downloading" pull_frac "$STATUS_DIR/pull.log" docker pull "$IMAGE:${tag#v}"; then
    out=$(tail -5 "$STATUS_DIR/pull.log" 2>/dev/null)
    case $out in
      # the app image is private: it refuses a pull without a key, and also with a key it isn't shared with (a friend's
      # key reads the repository but not the image). Either way the release's own files are enough: build it here, like
      # install.sh does. Only a key that can't fetch the release files either is the owner's to fix (step 2 says so).
      # (Until Dec 2026 a set-but-refused key stopped every update here, with "GitHub key refused" on Settings.)
      *nauthorized*|*denied*|*DENIED*)
        if [ -n "$TOKEN" ]; then log "$tag: the app image isn't shared with this GitHub key: building $tag here instead"
        else log "$tag: the image can't be downloaded without a GitHub key: building $tag here instead"; fi
        build=1 ;;
      *"manifest unknown"*|*"not found"*|*"NotFound"*) log "$tag: image not published yet"; return 0 ;;
      *"no space left"*)
        log "$tag: not enough free disk for the update"
        status "$cur" "$tag" false "$cur" "$tag" "not enough free disk for the update: free some space"
        return 1 ;;
      *)
        # offline, GitHub busy, a dropped connection: nothing changed yet, the next look tries again
        log "$tag: couldn't download the update ($(printf '%s' "$out" | tail -1 | cut -c1-120)): trying again later"
        return 0 ;;
    esac
  fi
  if [ "$build" = 0 ]; then
    progress update 3 6 "Checking it is genuine"
    ref=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE:${tag#v}" | grep "^$IMAGE@sha256:" | head -1)
    if ! verify "$ref"; then
      log "signature check FAILED for $ref: not installing"
      status "$cur" "$tag" false "$cur" "$tag" "signature check failed"
      return 1
    fi
  fi
  # 2. the bundle (compose files, setup CLI) at the release tag
  if [ "$build" = 1 ]; then progress update 2 6 "Getting the release"; fi
  prev_ref=$(git -C "$EVSIU_BUNDLE" rev-parse HEAD)
  # with the key, else (a public copy, a key GitHub refuses) without it
  if ! gh_git -C "$EVSIU_BUNDLE" fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag" \
    && ! { [ -n "$TOKEN" ] && git -C "$EVSIU_BUNDLE" fetch -q --depth 1 origin "refs/tags/$tag:refs/tags/$tag"; }; then
    d="couldn't download the update from GitHub"
    if [ -n "$TOKEN" ]; then case $(http_code "$API/repos/$REPO") in 401|404) d="GitHub key refused: make a new one (SELF-HOSTING.md)" ;; esac; fi
    log "$tag: $d"
    status "$cur" "$tag" false "$cur" "$tag" "$d"
    return 1
  fi
  mark prepare 0
  git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$tag"
  if [ "$build" = 1 ]; then
    # keep the running build for a rollback: the new one takes the evsiu-cinema:local name
    case $prev_img in evsiu-cinema:local|'') docker tag evsiu-cinema:local evsiu-cinema:prev 2>/dev/null && prev_img=evsiu-cinema:prev ;; esac
    mark prepare 0
    envset EVSIU_IMAGE evsiu-cinema:local
    # BuildKit writes its plain step log when the output isn't a terminal: the bar counts the finished steps
    if ! watch_run update 3 6 "Building" build_frac "$STATUS_DIR/build.log" docker compose build app; then
      log "$tag: the build failed (see $STATUS_DIR/build.log): staying on ${cur:-this version}"
      git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$prev_ref"
      envset EVSIU_IMAGE "$prev_img"
      unmark
      status "$cur" "$tag" false "$cur" "$tag" "couldn't build the update here: see updater/build.log"
      return 1
    fi
    ref=evsiu-cinema:local
  fi
  echo "$prev_ref $prev_img $cur" > "$STATUS_DIR/previous"
  tag_lines "$ENVF" > "$STATUS_DIR/previous-tags"
  mark switch 0
  switch_over
}

# 3. switch (app + every service to the versions this release lists), then make sure it all came up.
# Safe to run again from the start: resume() does when it was cut off.
# the quality profiles (config/recyclarr.yml: which copy counts as good) go into Radarr and Sonarr before setup points
# Seerr and the titles at them. Once per version of that file; the service's own daily run keeps them that way.
profiles_sum() { md5sum < "$EVSIU_BUNDLE/config/recyclarr.yml" 2>/dev/null || true; }
profiles_done() { [ "$(cat "$STATUS_DIR/profiles-done" 2>/dev/null)" = "$(profiles_sum)" ]; }
sync_profiles() {
  if profiles_done; then return 0; fi
  if timeout 300 docker compose run --rm -T --no-deps recyclarr sync > "$STATUS_DIR/profiles.log" 2>&1 < /dev/null; then
    profiles_sum > "$STATUS_DIR/profiles-done"
  else
    log "the quality profiles didn't sync (see updater/profiles.log): trying again later"
  fi
}

# Radarr and Sonarr connect to the app itself for some things, and refuse to while it doesn't answer or hasn't got the new key yet:
# setup leaves the file app-waits then. Once the app runs with what setup wrote, it connects those.
app_links() {
  docker compose up -d app > /dev/null 2>&1 || true
  [ -f "$STATUS_DIR/app-waits" ] || return 0
  healthy && docker compose --profile setup run --rm -T setup apply --only radarr,radarr-4k,sonarr,sonarr-4k --skip "$SKIP_SETUP" >> "$STATUS_DIR/setup.log" 2>&1 < /dev/null
}

switch_over() {
  progress update 4 6 "Switching over"
  envset EVSIU_IMAGE "$ref"; envset EVSIU_VERSION "$tag"
  sync_tags "$EVSIU_BUNDLE/deploy/.env.example"
  new_dirs
  up_stack
  progress update 5 6 "Starting up"
  if healthy && stack_ok; then
    sync_profiles
    if watch_run update 6 6 "Connecting the services" setup_frac "$STATUS_DIR/setup.log" docker compose --profile setup run --rm -T -e SETUP_PROGRESS=on setup apply --skip "$SKIP_SETUP"; then echo "$tag" > "$STATUS_DIR/setup-done"; fi
    # setup can write a key the app reads (SPORTARR_API_KEY on the first update with Sportarr): no-op when nothing changed
    app_links || log "Radarr and Sonarr aren't connected to the app yet: trying again later"
    log "now on $tag"
    status "$tag" "$tag" true "$cur" "$tag" ""
    unmark
    progress_done update
    recreate_self
    return 0
  fi
  log "$tag did not turn healthy: rolling back"
  go_back "rolled back: not healthy"
}
go_back() { # go_back WHY
  mark rollback 0
  progress update 5 6 "Going back to the version before"
  rollback
  status "$cur" "$tag" false "$cur" "$tag" "$1"
  unmark
  return 1
}

# compose makes a container's replacement as "0a1b2c3d4e5f_evsiu-cinema" and gives it the real name once the old one is
# gone. Cut off in between, it keeps the half-made one, never started, and drops the real one: the app would stay down.
# So: the real one still there = drop the half-made one; already gone = finish the renaming.
tidy_half_made() {
  docker ps -a --filter status=created --filter label=com.docker.compose.project=evsiu --format '{{.Names}}' 2>/dev/null | while IFS= read -r c; do
    real=$(printf '%s' "$c" | sed -nE 's/^[0-9a-f]{12}_(.+)$/\1/p')
    [ -n "$real" ] || continue
    if docker inspect "$real" > /dev/null 2>&1; then docker rm "$c"; else docker rename "$c" "$real"; fi > /dev/null 2>&1 || true
  done
}

# an install that was cut off (see mark): finish it, or go back when it was cut off again and again
resume() {
  f=$STATUS_DIR/installing
  [ -f "$f" ] || return 0
  if helper_pending; then return 0; fi
  had() { sed -n "s/^$1=//p" "$f"; }
  pid=$(had pid)
  # another updater (`updater.sh now` typed by hand) is in the middle of it right now
  if [ -n "$pid" ] && [ "$pid" != "$$" ] && grep -q updater "/proc/$pid/cmdline" 2>/dev/null; then return 0; fi
  tag=$(had tag) cur=$(had cur) ref=$(had ref) prev_ref=$(had prev_ref) prev_img=$(had prev_img)
  phase=$(had phase) tries=$(had tries)
  tries=$((${tries:-0} + 1))
  tidy_half_made
  case $phase in
    prepare)
      log "getting $tag was cut off: starting over"
      git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$prev_ref"
      [ -z "$prev_img" ] || envset EVSIU_IMAGE "$prev_img"
      unmark ;;
    switch)
      if [ "$tries" -gt 3 ]; then
        log "the update to $tag was cut off again and again: rolling back"
        go_back "rolled back: the update kept being cut off"
      else
        log "the update to $tag was cut off: finishing it"
        mark switch "$tries"
        switch_over
      fi ;;
    *)
      log "going back to ${cur:-the previous version} was cut off: finishing it"
      go_back "rolled back: not healthy" ;;
  esac
}

# a service a release adds needs its config folder owned by the stack's user before its first start (Sportarr, Dec 2026:
# not a linuxserver image, so it can't fix the owner itself)
new_dirs() {
  docker compose --profile setup run --rm -T --entrypoint sh setup -c 'for d in sportarr bazarr; do [ -d "/appdata/$d" ] || { mkdir -p "/appdata/$d" && chown "$PUID:$PGID" "/appdata/$d"; }; done' > /dev/null 2>&1 || true
}

# After an update the release's own updater finishes the job. The update itself ran in the PREVIOUS updater (a running shell keeps
# the script it started with), which can't know what the new release wires up (Bazarr for subtitle requests: 0.18.4's updater
# skipped it). So once per version, when the stack is up and nobody is watching, this script runs
# setup again with its own list and brings the app in line with any key setup wrote. Tried every half hour until it works.
post_update() {
  v=$(envget EVSIU_VERSION)
  [ -n "$v" ] || return 0
  if [ "$(cat "$STATUS_DIR/setup-done" 2>/dev/null)" = "$v" ] && profiles_done && [ ! -f "$STATUS_DIR/app-waits" ]; then return 0; fi
  [ -n "$(docker compose ps -q app 2>/dev/null)" ] || return 0
  bad=$(docker compose ps -a --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null | awk '$1 != "setup" && $1 != "apk-fetch" && ($2 != "running" || $3 == "unhealthy" || $3 == "starting") {print $1}')
  [ -z "$bad" ] || return 0
  if playing; then return 0; fi
  # a step that keeps failing (an indexer key the owner must fix) is left to Settings > Setup after a few tries
  n=$(cat "$STATUS_DIR/setup-tries" 2>/dev/null || true)
  case $n in "$v "*) n=${n#"$v "} ;; *) n=0 ;; esac
  [ "$n" -lt 6 ] || return 0
  echo "$v $((n + 1))" > "$STATUS_DIR/setup-tries"
  log "finishing $v: connecting the services"
  sync_profiles
  if watch_run finish 1 1 "Connecting the services" setup_frac "$STATUS_DIR/setup.log" docker compose --profile setup run --rm -T -e SETUP_PROGRESS=on setup apply --skip "$SKIP_SETUP"; then
    progress_done finish
    app_links || log "Radarr and Sonarr aren't connected to the app yet: trying again later"
    echo "$v" > "$STATUS_DIR/setup-done"
    log "$v: services connected"
  else
    progress_done finish
    log "$v: some connections didn't finish (see updater/setup.log): trying again later"
  fi
}

# bring the updater itself in line with the release's compose file. It can't do that itself: compose stops the old
# container first, which kills this script (and the compose call) before the new one is started, leaving no updater.
# A one-off helper container does it a few seconds later; when nothing changed compose leaves us running, and the
# loop reloads its own script.
# that helper replaces this container (and this process) within seconds: start nothing while it is about, or it cuts an
# install off half way and leaves the app stopped (seen 19 Dec when Update now came right after an update)
helper_pending() { [ -n "$(docker ps -q --filter name=^evsiu-updater-recreate$ 2>/dev/null)" ]; }
recreate_self() {
  img=$(docker inspect -f '{{.Config.Image}}' evsiu-updater 2>/dev/null) || return 0
  docker rm -f evsiu-updater-recreate > /dev/null 2>&1 || true
  docker run -d --rm --name evsiu-updater-recreate -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$EVSIU_BUNDLE:$EVSIU_BUNDLE" -w "$(pwd)" --entrypoint sh "$img" -c 'sleep 3; timeout 300 docker compose up -d updater' > /dev/null 2>&1 || true
}

rollback() {
  [ -f "$STATUS_DIR/previous" ] || { log "nothing to roll back to"; return 1; }
  read -r prev_ref prev_img prev_ver < "$STATUS_DIR/previous"
  git -C "$EVSIU_BUNDLE" -c advice.detachedHead=false checkout -q "$prev_ref"
  envset EVSIU_IMAGE "$prev_img"; envset EVSIU_VERSION "${prev_ver:-}"
  sync_tags "$STATUS_DIR/previous-tags"
  up_stack
  healthy && log "back on ${prev_ver:-the previous version}" || log "previous version is not healthy either: check 'docker compose logs app'"
}

check() { # check [force]
  if helper_pending; then log "the updater is being brought up to date: looking again in a minute"; return 0; fi
  load_token
  resume || true
  # the update that was cut off is finished now, and the helper it started is about to replace this updater
  if helper_pending; then return 0; fi
  [ "${1:-}" != force ] || progress update 1 6 "Checking for a new version"
  cur=$(envget EVSIU_VERSION)
  # installed from a commit, not a release (EVSIU_VERSION unset): it counts as the release it was built on
  # (v1.2.3-4-gabc → v1.2.3), so only a newer release replaces it, never the same or an older one
  if [ -z "$cur" ]; then
    cur=$(git -C "${EVSIU_BUNDLE:-../..}" describe --tags --match 'v[0-9]*' 2>/dev/null || true)
    cur=${cur%%-*}
  fi
  tag=$(latest_tag)
  if [ -z "$tag" ]; then
    # say why on Settings > Setup when it is something the owner can fix; a busy or unreachable GitHub just waits
    code=$(http_code "$API/repos/$REPO")
    case $code in
      401) log "GitHub refused the key (expired, or no longer invited)"
           status "${cur:-}" "" false "${cur:-}" "" "GitHub key refused: make a new one (SELF-HOSTING.md)" ;;
      404) if [ -n "$TOKEN" ]; then
             log "the key can't see $REPO (invite not accepted, or 'repo' box not ticked)"
             status "${cur:-}" "" false "${cur:-}" "" "GitHub key refused: make a new one (SELF-HOSTING.md)"
           else
             # the copy went private: GitHub answers, but not for this repository without a key
             log "the repository is private now: updates need a GitHub key"
             status "${cur:-}" "" false "${cur:-}" "" "Updates need your GitHub key (SELF-HOSTING.md)"
           fi ;;
      403|429) log "GitHub is limiting requests right now: trying again later" ;;
      '') log "GitHub can't be reached (offline?): trying again later" ;;
      *) log "no release found (GitHub said $code)" ;;
    esac
    return 0
  fi
  # the key works again: forget the old "key refused"
  grep -qE 'GitHub key (refused|need)|need your GitHub key' "$STATUS_DIR/last.json" 2>/dev/null && rm -f "$STATUS_DIR/last.json"
  status "${cur:-}" "$tag"
  if [ -n "$cur" ] && ! newer "$tag" "$cur"; then return 0; fi
  [ "${1:-}" = force ] || auto_on || { log "$tag available; automatic updates are off"; return 0; }
  [ "${1:-}" = force ] || in_window || return 0
  if [ "${1:-}" != force ] && playing; then log "$tag waits: someone is watching (looks again in 30 min)"; return 0; fi
  install "$tag" || true
}

# one tick of the loop (TICK_S, a minute), cut short when Settings > Setup asks for something (Update now, a provider
# change), so its bar starts within seconds instead of up to a minute
tick() {
  case ${TICK_S:-60} in *[!0-9]*) sleep "$TICK_S"; return 0 ;; esac
  t=0 s=5
  [ "${TICK_S:-60}" -ge 5 ] || s=${TICK_S:-60}
  while [ "$t" -lt "${TICK_S:-60}" ]; do
    # (a request waiting for the helper that replaces this updater doesn't cut the tick short: the loop would spin)
    if { [ -f "$STATUS_DIR/now" ] && ! helper_pending; } || [ -f "$STATUS_DIR/provider.env" ]; then return 0; fi
    sleep "$s"; t=$((t + s))
  done
}

case ${1:-loop} in
  verify) verify "$2" ;;
  rollback) rollback ;;
  now) command -v git > /dev/null || apk add -q --no-cache git; rc=0; check force || rc=$?; progress_done update; exit "$rc" ;;
  check) command -v git > /dev/null || apk add -q --no-cache git; check ;;
  provider) apply_provider ;;
  finish) post_update ;;
  storage) apply_storage ;;
  loop)
    command -v git > /dev/null || apk add -q --no-cache git > /dev/null
    last=0
    # an update checks out a new copy of this script, but a running shell keeps the copy it started with:
    # start again from the new one once it changes (the same process, so the container keeps running)
    self=$(md5sum < "$0")   # busybox in the docker:cli image has md5sum, not cksum
    while true; do
      # first an update that was cut off, whatever the hour: the app may be stopped
      if [ -f "$STATUS_DIR/installing" ]; then resume || true; progress_done update; fi
      helper_pending || post_update || true
      now=$(date +%s)
      # look every EVERY_H hours, and every half hour in the install window (a found release waits there for no one watching)
      if [ $((now - last)) -ge $((EVERY_H * 3600)) ] || in_window; then
        check || true
        progress_done update
        last=$now
      fi
      # "Update now" on Settings > Setup leaves a request file: looked for every minute
      i=0
      while [ "$i" -lt 30 ]; do
        # (left in place while the helper replaces this updater: the new one picks it up)
        if [ -f "$STATUS_DIR/now" ] && ! helper_pending; then
          rm -f "$STATUS_DIR/now"
          log "update requested on Settings > Setup"
          check force || true
          progress_done update
          last=$(date +%s)
        fi
        if [ -f "$STATUS_DIR/installing" ]; then resume || true; progress_done update; fi
        apply_provider || true
        apply_storage || true
        tick; i=$((i + 1))
        if [ "$(md5sum < "$0" 2>/dev/null)" != "$self" ]; then log "updater changed: restarting it"; exec /bin/sh "$0" loop; fi
      done
    done
    ;;
  *) echo "usage: updater.sh [loop|now|check|provider|storage|finish|rollback|verify REF]" >&2; exit 2 ;;
esac

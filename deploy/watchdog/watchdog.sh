#!/bin/sh
# evsiu watchdog — runs in the "watchdog" compose service (docker CLI image: busybox sh, wget, df, find, awk).
# Every WATCH_INTERVAL seconds:
#   - containers that Docker reports unhealthy or stuck restarting (rclone, NzbDav/AltMount, Jellyfin, … — every
#     service in compose.yml has a healthcheck)                                   → ntfy, priority high
#   - a watched filesystem over DISK_ALERT_PCT % (appdata, NVMe cache, tank/media, tank/backups) → ntfy, high
#   - the newest nightly ledger backup older than BACKUP_MAX_AGE_H hours (or none) → ntfy, high
#   - optional Uptime Kuma push heartbeats: KUMA_PUSH_WATCHDOG every pass, KUMA_PUSH_BACKUP while the backup is fresh
# Alerts fire on the transition to bad, repeat every REMIND_EVERY_MIN minutes while still bad, and send one
# "resolved" when it clears. No ntfy topic configured → the alerts only go to the container log.
# Test hooks: WATCH_ONCE=1 (one pass), DOCKER (docker command), STATE_FILE.
set -u

INTERVAL=${WATCH_INTERVAL:-60}
PCT=${DISK_ALERT_PCT:-90}
PATHS=${DISK_PATHS:-}
BACKUP_DIR=${BACKUP_DIR:-}
BACKUP_MAX_AGE_H=${BACKUP_MAX_AGE_H:-26}
REMIND=${REMIND_EVERY_MIN:-360}
STATE=${STATE_FILE:-/state/watchdog.state}
DOCKER=${DOCKER:-docker}
NTFY_URL=${NTFY_URL:-https://ntfy.sh}
NTFY_TOPIC=${NTFY_TOPIC:-}
NTFY_TOKEN=${NTFY_TOKEN:-}
HOST_LABEL=${HOST_LABEL:-evsiu media}

log() { echo "$(date '+%Y-%m-%dT%H:%M:%S') $*"; }

# notify TITLE PRIORITY TAGS BODY
notify() {
  log "ALERT [$2] $1 — $4"
  [ -n "$NTFY_TOPIC" ] || return 0
  if [ -n "$NTFY_TOKEN" ]; then
    wget -q -T 15 -O /dev/null --header "Title: $1" --header "Priority: $2" --header "Tags: $3" \
      --header "Authorization: Bearer $NTFY_TOKEN" --post-data "$4" "$NTFY_URL/$NTFY_TOPIC" || log "ntfy: send failed"
  else
    wget -q -T 15 -O /dev/null --header "Title: $1" --header "Priority: $2" --header "Tags: $3" \
      --post-data "$4" "$NTFY_URL/$NTFY_TOPIC" || log "ntfy: send failed"
  fi
}

push() { # push URL MSG — Uptime Kuma push monitor (GET …?status=up&msg=…)
  [ -n "$1" ] || return 0
  case $1 in *\?*) sep='&' ;; *) sep='?' ;; esac
  wget -q -T 15 -O /dev/null "$1${sep}status=up&msg=$2" || log "uptime kuma push failed"
}

# one line per current problem: key|message
collect() {
  out=$1
  : > "$out"
  for n in $($DOCKER ps --filter health=unhealthy --format '{{.Names}}' 2>/dev/null); do
    echo "health:$n|container $n is unhealthy (docker inspect $n → .State.Health.Log)" >> "$out"
  done
  for n in $($DOCKER ps --filter status=restarting --format '{{.Names}}' 2>/dev/null); do
    echo "restart:$n|container $n keeps restarting (docker compose logs --tail 50 $n)" >> "$out"
  done
  if ! $DOCKER ps --format '{{.Names}}' > /dev/null 2>&1; then
    echo "docker|cannot talk to Docker (socket mount?)" >> "$out"
  fi
  for p in $PATHS; do
    [ -d "$p" ] || continue
    used=$(df -P "$p" 2>/dev/null | awk 'NR==2 { sub("%", "", $5); print $5 }')
    [ -n "$used" ] || continue
    if [ "$used" -gt "$PCT" ]; then
      echo "disk:$p|${p#/watch/} is ${used}% full (alert above ${PCT}%)" >> "$out"
    fi
  done
  BACKUP_FRESH=0
  if [ -n "$BACKUP_DIR" ]; then
    if [ -n "$(find "$BACKUP_DIR" -maxdepth 1 -name 'evsiu-state-*.db' -mmin -$((BACKUP_MAX_AGE_H * 60)) 2>/dev/null | head -n 1)" ]; then
      BACKUP_FRESH=1
    else
      newest=$(find "$BACKUP_DIR" -maxdepth 1 -name 'evsiu-state-*.db' 2>/dev/null | sort | tail -n 1)
      echo "backup|no ledger backup in the last ${BACKUP_MAX_AGE_H} h (newest: ${newest:-none}) — check the app log for state.backup.nightly" >> "$out"
    fi
  fi
}

pass() {
  now=$(date +%s)
  new="$STATE.new"
  next="$STATE.next"
  collect "$new"
  touch "$STATE"
  : > "$next"
  # still bad / newly bad
  while IFS='|' read -r key msg; do
    [ -n "$key" ] || continue
    old=$(awk -F'|' -v k="$key" '$1 == k { print $2 "|" $3; exit }' "$STATE")
    if [ -z "$old" ]; then
      notify "$HOST_LABEL: problem" high warning "$msg"
      echo "$key|$now|$now|$msg" >> "$next"
    else
      since=${old%%|*}
      last=${old#*|}
      if [ $((now - last)) -ge $((REMIND * 60)) ]; then
        notify "$HOST_LABEL: still a problem" high warning "$msg (since $(date -d "@$since" '+%a %H:%M' 2>/dev/null || echo "$since"))"
        last=$now
      fi
      echo "$key|$since|$last|$msg" >> "$next"
    fi
  done < "$new"
  # resolved
  while IFS='|' read -r key since last msg; do
    [ -n "$key" ] || continue
    if ! awk -F'|' -v k="$key" '$1 == k { found = 1 } END { exit !found }' "$new"; then
      notify "$HOST_LABEL: resolved" default white_check_mark "resolved: $msg"
    fi
  done < "$STATE"
  mv "$next" "$STATE"
  rm -f "$new"
  push "${KUMA_PUSH_WATCHDOG:-}" "ok"
  [ "$BACKUP_FRESH" = 1 ] && push "${KUMA_PUSH_BACKUP:-}" "fresh"
  touch "$(dirname "$STATE")/heartbeat"
}

mkdir -p "$(dirname "$STATE")"
if [ -n "$NTFY_TOPIC" ]; then ntfy_state=on; else ntfy_state="off (log only)"; fi   # never log the topic: on ntfy.sh it is the secret
log "watchdog: every ${INTERVAL}s; disk > ${PCT}% on: ${PATHS:-none}; backup dir: ${BACKUP_DIR:-none}; ntfy: $ntfy_state"
if [ "${WATCH_ONCE:-0}" = 1 ]; then
  pass
  exit 0
fi
while :; do
  pass
  sleep "$INTERVAL"
done

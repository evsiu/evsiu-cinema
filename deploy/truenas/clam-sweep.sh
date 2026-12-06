#!/bin/sh
# clam-sweep: every 5 minutes scan files that appeared or changed under /scan (downloads + media library) with the
# clamav container's clamd; infected files are moved (ALL hardlinks of them) to /quarantine and an ntfy alert is sent.
# A full pass over the downloads folder runs once a day. Runs in a docker:cli container with the Docker socket.
CLAM=${CLAM:-clamav}
NTFY=${NTFY:-}   # http://<NAS_IP>:8097/vpn-guard, passed in by the installer
LOG=${LOG:-/state/clam-sweep.log}
INTERVAL=${INTERVAL:-300}
say() { echo "$(date -u +%FT%TZ) $*" | tee -a "$LOG"; }
scan() { # $1 = find args; reads nothing else
  out=$(docker exec "$CLAM" sh -c "find $1 -type f -print0 2>/dev/null | xargs -0 -r clamdscan --fdpass --no-summary 2>&1")
  echo "$out" | grep ' FOUND$' | while IFS= read -r line; do
    p=${line%%: *}; sig=${line#*: }; sig=${sig% FOUND}
    say "INFECTED $p ($sig)"
    docker exec "$CLAM" sh -c 'd=/quarantine/$(date +%F-%H%M%S); mkdir -p "$d"; ino=$(stat -c %i "$1"); find /scan -xdev -inum "$ino" -exec mv -f {} "$d"/ \; ; chmod -R go-rwx "$d"' sh "$p"
    wget -q -O /dev/null -T5 --header "Title: Malware quarantined" --header "Priority: urgent" --post-data "$sig in $(basename "$p"). Moved to quarantine." "$NTFY" 2>/dev/null
  done
}
last_full=0
say "clam-sweep started"
while true; do
  until docker exec "$CLAM" clamdscan --ping 1:2 >/dev/null 2>&1; do sleep 15; done
  scan "/scan -mmin -12"
  now=$(date +%s)
  if [ $((now - last_full)) -gt 86400 ]; then say "daily full pass over downloads"; scan "/scan/downloads"; last_full=$now; fi
  sleep "$INTERVAL"
done

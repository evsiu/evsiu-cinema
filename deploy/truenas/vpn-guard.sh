#!/bin/sh
# vpn-guard: the download side of the stack runs ONLY while the VPN is up and not leaking.
# Every 15 s: gluetun must be healthy, must report a public IPv4 (asked from inside its tunnel), and that IP must
# differ from this network's own public IPv4. Two failed checks in a row stop the protected containers; three good
# ones start the ones the guard stopped (never anything you stopped yourself). Runs as a tiny container with the
# Docker socket (see vpn-guard-install.sh). Alerts go to ntfy.
# Usenet-only since 2026-10-30: only what actually runs inside the tunnel is protected. radarr/sonarr/prowlarr/bazarr/lidarr sit on
# their own network (they never used the VPN), so stopping them when the tunnel dropped only caused outages and protected nothing.
PROTECTED=${PROTECTED:-"qbittorrent byparr"}
STATE=${STATE:-/state/stopped}
NTFY=${NTFY:-}   # http://<NAS_IP>:8097/vpn-guard, passed in by the installer
TUNNEL=${TUNNEL:-gluetun}
INTERVAL=${INTERVAL:-15}
mkdir -p "$(dirname "$STATE")"; touch "$STATE"
bad=0; good=0; tripped=0; home=""; homeAt=0
[ -s "$STATE" ] && tripped=1
say() { echo "$(date -u +%FT%TZ) $*"; }
notify() { wget -q -O /dev/null -T5 --header "Title: VPN guard" --header "Priority: high" --post-data "$1" "$NTFY" 2>/dev/null || true; }
while true; do
  now=$(date +%s)
  if [ $((now - homeAt)) -gt 600 ]; then h=$(wget -4 -qO- -T8 https://ifconfig.io/ip 2>/dev/null | tr -d '[:space:]'); [ -n "$h" ] && home=$h; homeAt=$now; fi
  reason=""
  st=$(docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$TUNNEL" 2>/dev/null)
  [ "$st" = "running healthy" ] || reason="$TUNNEL is '$st'"
  if [ -z "$reason" ]; then
    vip=$(docker exec "$TUNNEL" wget -4 -qO- -T8 https://ifconfig.io/ip 2>/dev/null | tr -d '[:space:]')
    if [ -z "$vip" ]; then reason="no traffic through the tunnel"
    elif [ -n "$home" ] && [ "$vip" = "$home" ]; then reason="tunnel exit IP equals the home IP (leak)"; fi
  fi
  if [ -n "$reason" ]; then
    good=0; bad=$((bad + 1))
    if [ "$bad" -ge 2 ] && [ "$tripped" = 0 ]; then
      say "TRIP: $reason; stopping: $PROTECTED"
      for c in $PROTECTED; do
        if [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = true ]; then docker stop -t 20 "$c" >/dev/null 2>&1 && echo "$c" >> "$STATE"; fi
      done
      tripped=1
      notify "VPN is down or leaking ($reason). Stopped: $(tr '\n' ' ' < "$STATE")"
    fi
  else
    bad=0; good=$((good + 1))
    if [ "$good" -ge 3 ] && [ "$tripped" = 1 ]; then
      say "RECOVER: tunnel healthy (exit $vip); starting: $(tr '\n' ' ' < "$STATE")"
      while read -r c; do [ -n "$c" ] && docker start "$c" >/dev/null 2>&1; done < "$STATE"
      : > "$STATE"; tripped=0
      notify "VPN is back (exit $vip). Restarted the download stack."
    fi
  fi
  sleep "$INTERVAL"
done

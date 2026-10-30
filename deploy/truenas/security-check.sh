#!/usr/bin/env bash
# evsiu Media — read-only security check of the NAS stack (run as root in the TrueNAS shell):
#   bash /mnt/tank/backups/incoming/evsiu-security-check.sh
# Checks, prints PASS / WARN / FAIL per line, and changes nothing. It never prints a key, password or token.
#   1. VPN: gluetun healthy, its public IP differs from the home IP, every protected container egresses through it
#   2. Usenet path: which IP AltMount reaches the provider from (VPN or home), TLS port in use
#   3. Open ports: everything listening on all interfaces
#   4. Malware: ClamAV and the sweep running, signatures fresh, quarantine empty (and why streamed files are not read)
#   5. Library hygiene (names only, no file is opened): executables / scripts in the media tree, non-media in the import dir
#   6. Secrets: permissions of app.env and the *arr config files
#   7. Containers: which run as root, which have the Docker socket, whether the tunnel blocks streaming
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root (sudo -i first)"; exit 1; }
APPDATA=/mnt/apps/appdata
MEDIA=${MEDIA:-/mnt/tank/media}
pass() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$*"; W=$((W+1)); }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; F=$((F+1)); }
hdr()  { printf '\n== %s\n' "$*"; }
W=0; F=0
ip4() { tr -d '[:space:]' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; }
# the apps ship curl, wget or neither (linuxserver images have curl; gluetun has wget): try both, then python
egress() {
  docker exec "$1" sh -c 'curl -4 -s -m8 https://ifconfig.io/ip 2>/dev/null || wget -4 -qO- -T8 https://ifconfig.io/ip 2>/dev/null || python3 -c "import urllib.request;print(urllib.request.urlopen(\"https://ifconfig.io/ip\",timeout=8).read().decode())" 2>/dev/null' 2>/dev/null | ip4
}
# does this container send its web traffic through a proxy (gluetun's HTTP proxy)? names only, never the value
proxied() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null | grep -Eiq '^(http|https|all)_proxy=.*(gluetun|:8888)'; }
running() { docker ps --format '{{.Names}}' | grep -qx "$1"; }

hdr "1. VPN"
HOME_IP=$(curl -4 -s -m8 https://ifconfig.io/ip | ip4)
[ -n "${HOME_IP:-}" ] && pass "home public IP read (not shown)" || warn "could not read the home IP"
if running gluetun; then
  st=$(docker inspect -f '{{.State.Health.Status}}' gluetun 2>/dev/null)
  [ "$st" = healthy ] && pass "gluetun is healthy" || fail "gluetun health is '$st'"
  VPN_IP=$(egress gluetun)
  if [ -z "${VPN_IP:-}" ]; then fail "no traffic through the tunnel"
  elif [ "$VPN_IP" = "${HOME_IP:-x}" ]; then fail "gluetun's public IP equals the home IP: the VPN is leaking"
  else pass "gluetun egress differs from home (VPN active)"; fi
  for c in qbittorrent prowlarr byparr sonarr radarr lidarr bazarr; do
    running "$c" || continue
    nm=$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$c")
    ip=$(egress "$c")
    if [ -n "$ip" ] && [ "$ip" = "${VPN_IP:-}" ]; then pass "$c egresses through the VPN"
    elif [ -z "$ip" ]; then
      case "$nm" in container:*) warn "$c shares gluetun's network (all traffic is in the tunnel) but has no tool to test with";; *)
        if proxied "$c"; then warn "$c is on its own network with a proxy setting; no tool in it to prove the egress IP"
        else fail "$c is on its own network (net=$nm), not in gluetun's, and could not be tested: check its proxy setting in the app (Prowlarr: Settings → Indexers → proxy)"; fi;; esac
    elif [ "$ip" = "${HOME_IP:-x}" ]; then
      case "$c" in
        qbittorrent|byparr) fail "$c egresses from the HOME IP (net=$nm): traffic is not going through the VPN" ;;
        *) warn "$c uses the home IP (by design since the Usenet-only switch: indexers and Usenet are not torrents, so the VPN is not used for them)" ;;
      esac
    else warn "$c egresses from a third IP (net=$nm)"; fi
  done
else
  fail "gluetun is not running"
fi
running vpn-guard && pass "vpn-guard is running (stops the protected containers when the tunnel drops)" || warn "vpn-guard container not found"

hdr "2. Usenet path"
for c in altmount evsiu-altmount; do
  running "$c" || continue
  ip=$(egress "$c")
  if [ -n "$ip" ] && [ "$ip" = "${VPN_IP:-}" ]; then pass "AltMount reaches the provider through the VPN"
  elif [ -n "$ip" ] && [ "$ip" = "${HOME_IP:-x}" ]; then warn "AltMount reaches the provider from the HOME IP (TLS-encrypted, but your ISP and the provider see your own address). Route it through gluetun only if you accept the speed cost: see SECURITY.md"
  else warn "AltMount egress could not be classified"; fi
done
if [ -f "$APPDATA/altmount/config.yaml" ]; then
  grep -Eq '^\s*tls:\s*true' "$APPDATA/altmount/config.yaml" && pass "AltMount provider uses TLS" || warn "AltMount provider TLS is not set to true in config.yaml"
fi

hdr "3. Ports listening on every interface"
ss -H -ltnp 2>/dev/null | awk '$4 ~ /^(0\.0\.0\.0|\*|\[::\]):/ {print $4}' | sed 's/.*://' | sort -n -u | tr '\n' ' ' | fold -w 100 | sed 's/^/    /'
echo
warn "review the list above: only the TrueNAS UI (80/443), SMB, SSH and the apps you open on the LAN belong here; none should be forwarded on the router"

hdr "4. Malware"
if running clamav; then
  pass "clamav container is running"
  age=$(docker exec clamav sh -c 'find /var/lib/clamav -name "*.c[vl]d" -mtime -2 | wc -l' 2>/dev/null)
  [ "${age:-0}" -gt 0 ] && pass "signatures updated in the last 2 days" || warn "ClamAV signatures look older than 2 days"
else fail "clamav is not running"; fi
running clam-sweep && pass "clam-sweep is running (scans new files every 5 min, full pass daily)" || warn "clam-sweep container not found"
q=$(find /mnt/apps/appdata -maxdepth 3 -type d -name quarantine 2>/dev/null | head -1)
if [ -n "$q" ]; then n=$(find "$q" -type f | wc -l); [ "$n" -eq 0 ] && pass "quarantine is empty" || fail "$n file(s) in quarantine ($q): look at them"; fi
echo "    note: streamed (symlinked) files are never read by the sweep: reading them would download every title from Usenet."
echo "    Protection for those is: no executables accepted (section 5), no extraction on the NAS, Jellyfin kept updated, containers unprivileged."

hdr "5. Library hygiene (names only)"
bad=$(find "$MEDIA" -xdev \( -type f -o -type l \) \( -iname '*.exe' -o -iname '*.bat' -o -iname '*.cmd' -o -iname '*.scr' -o -iname '*.com' -o -iname '*.msi' -o -iname '*.lnk' -o -iname '*.vbs' -o -iname '*.ps1' -o -iname '*.jar' -o -iname '*.js' -o -iname '*.sh' -o -iname '*.apk' -o -iname '*.dll' \) 2>/dev/null | head -20)
[ -z "$bad" ] && pass "no executables or scripts in the media tree" || { fail "executables/scripts found:"; echo "$bad" | sed 's/^/      /'; }
imp="$MEDIA/.altmount/completed"
if [ -d "$imp" ]; then
  odd=$(find "$imp" -xdev \( -type f -o -type l \) ! \( -iname '*.mkv' -o -iname '*.mp4' -o -iname '*.m4v' -o -iname '*.avi' -o -iname '*.ts' -o -iname '*.srt' -o -iname '*.ass' -o -iname '*.sub' -o -iname '*.idx' -o -iname '*.nfo' -o -iname '*.jpg' -o -iname '*.png' \) 2>/dev/null | head -10)
  [ -z "$odd" ] && pass "import folder holds only media / subtitle / image files" || { warn "unexpected file types in the import folder:"; echo "$odd" | sed 's/^/      /'; }
fi

hdr "6. Secrets"
for f in "$APPDATA/evsiu-cinema/app.env" "$APPDATA/evsiu-ondemand/ondemand.env" "$APPDATA/evsiu-cinema/indexers.env"; do
  [ -e "$f" ] || continue
  m=$(stat -c %a "$f")
  if [ "$m" = 600 ] || [ "$m" = 400 ]; then pass "$(basename "$f") mode $m"
  elif command -v getfacl >/dev/null && getfacl -p "$f" 2>/dev/null | grep -Eq '^(group|other)::---|^other::---'; then pass "$(basename "$f") mode shows $m but the ACL gives group/other no access"
  else warn "$(basename "$f") mode $m: only the owner should be able to read it (a TrueNAS ACL dataset can show a different mode than chmod set)"; fi
done
for a in radarr sonarr prowlarr; do
  f="$APPDATA/$a/config.xml"; [ -e "$f" ] || continue
  m=$(stat -c %a "$f"); case "$m" in *4|*5|*6|*7) warn "$a/config.xml is world-readable (mode $m)";; *) pass "$a/config.xml mode $m";; esac
done

hdr "7. Containers"
for c in $(docker ps --format '{{.Names}}' | grep -Ei 'evsiu|altmount|rclone|jellyfin|radarr|sonarr|prowlarr|seerr|bazarr|clam|vpn-guard|watchdog|diun'); do
  u=$(docker inspect -f '{{.Config.User}}' "$c"); priv=$(docker inspect -f '{{.HostConfig.Privileged}}' "$c")
  sock=$(docker inspect -f '{{range .Mounts}}{{.Source}} {{end}}' "$c" | grep -c docker.sock)
  note=""; [ "$priv" = true ] && note="$note PRIVILEGED"; [ "$sock" -gt 0 ] && note="$note docker.sock"
  case "$c" in radarr|sonarr|bazarr|prowlarr|lidarr|jellyfin) ;; *) { [ -z "$u" ] || [ "$u" = 0 ]; } && note="$note root-user";; esac
  [ -n "$note" ] && echo "    $c:$note"
done
echo "    (root / docker.sock are expected for rclone (FUSE), vpn-guard, clam-sweep and watchdog; anything else deserves a look)"
ts=$(sed -n 's/^TUNNEL_STREAMING=//p' "$APPDATA/evsiu-cinema/app.env" 2>/dev/null | tail -1)
[ "${ts:-block}" = block ] && pass "video through the Cloudflare tunnel is blocked (TUNNEL_STREAMING=${ts:-block})" || warn "TUNNEL_STREAMING=$ts"

printf '\nResult: %d fail, %d warn.\n' "$F" "$W"
[ "$F" -eq 0 ]

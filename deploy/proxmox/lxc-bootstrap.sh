#!/usr/bin/env bash
# evsiu — runs INSIDE the media CT (pushed by create-lxc.sh). Idempotent.
# Docker CE + compose plugin from download.docker.com, daemon.json (local log driver with rotation, live-restore),
# the apps user/group (568), directories, and /mnt/remote as a shared mount point for rclone's FUSE mount.
set -euo pipefail

DRY_RUN=0
APPS_ID=${APPS_ID:-568}
for a in "$@"; do
  case $a in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) echo "usage: $0 [--dry-run]   (run inside the media CT; create-lxc.sh does it for you)"; exit 0 ;;
    *) echo "unknown option $a" >&2; exit 1 ;;
  esac
done
run() { if [ "$DRY_RUN" = 1 ]; then echo "    [dry-run] $*"; else "$@"; fi; }
say() { echo "==> $*"; }

say "packages"
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  run apt-get update -qq
  run apt-get install -y -qq ca-certificates curl gnupg fuse3 jq
  run install -m 0755 -d /etc/apt/keyrings
  if [ ! -f /etc/apt/keyrings/docker.asc ]; then run curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc; fi
  codename=$(. /etc/os-release && echo "$VERSION_CODENAME")
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $codename stable" > /tmp/docker.list
  run install -m 0644 /tmp/docker.list /etc/apt/sources.list.d/docker.list
  run apt-get update -qq
  run apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
else
  echo "    ok  docker $(docker --version | cut -d' ' -f3 | tr -d ,) + compose $(docker compose version --short)"
fi

say "docker daemon.json"
cat > /tmp/daemon.json <<'EOF'
{
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "storage-driver": "overlay2",
  "live-restore": true,
  "default-address-pools": [{ "base": "172.31.0.0/16", "size": 24 }]
}
EOF
if ! cmp -s /tmp/daemon.json /etc/docker/daemon.json 2>/dev/null; then
  run install -D -m 0644 /tmp/daemon.json /etc/docker/daemon.json
  run systemctl restart docker
else echo "    ok  /etc/docker/daemon.json"; fi

say "apps user/group $APPS_ID"
getent group apps >/dev/null || run groupadd -g "$APPS_ID" apps
id apps >/dev/null 2>&1 || run useradd -u "$APPS_ID" -g "$APPS_ID" -M -s /usr/sbin/nologin apps
getent group render >/dev/null && { id -nG apps 2>/dev/null | grep -qw render || run usermod -aG render apps; }

say "directories"
for d in /srv/appdata/{jellyfin/config,seerr,radarr,radarr-4k,sonarr,sonarr-4k,sportarr,prowlarr,bazarr,recyclarr,cleanuparr,maintainerr,nzbdav,qbittorrent,fastchannels/data,fastchannels/adb,evsiu-cinema/config,evsiu-cinema/cache} \
         /srv/cache/{rclone,heads,jellyfin,host} /mnt/remote /mnt/backups/evsiu-cinema; do
  [ -d "$d" ] || run mkdir -p "$d"
done
run chown "$APPS_ID:$APPS_ID" /srv/appdata /srv/appdata/* /srv/appdata/*/* /srv/cache/rclone /srv/cache/heads /srv/cache/jellyfin /mnt/remote 2>/dev/null || true
for d in /mnt/media/{movies,movies-4k,tv,tv-4k,sports,keep/movies,keep/tv,recordings,downloads/torrents}; do
  if [ -d /mnt/media ] && [ ! -d "$d" ]; then run install -d -o "$APPS_ID" -g "$APPS_ID" -m 2775 "$d"; fi
done

say "/mnt/remote as a shared mount (rclone's FUSE mount must propagate to the CT and back into consumers)"
cat > /tmp/evsiu-remote-shared.service <<'EOF'
[Unit]
Description=evsiu: make /mnt/remote a shared mount point for rclone (rshared/rslave binds)
Before=docker.service
RequiresMountsFor=/mnt

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'mountpoint -q /mnt/remote || mount --bind /mnt/remote /mnt/remote; mount --make-rshared /mnt/remote'

[Install]
WantedBy=multi-user.target
EOF
if ! cmp -s /tmp/evsiu-remote-shared.service /etc/systemd/system/evsiu-remote-shared.service 2>/dev/null; then
  run install -m 0644 /tmp/evsiu-remote-shared.service /etc/systemd/system/evsiu-remote-shared.service
  run systemctl daemon-reload
  run systemctl enable --now evsiu-remote-shared.service
else echo "    ok  evsiu-remote-shared.service"; fi

say "checks"
for dev in /dev/dri/renderD128 /dev/net/tun /dev/fuse; do stat -c '    %n %A %U:%G' "$dev" 2>/dev/null || echo "    $dev MISSING"; done
findmnt -no TARGET,PROPAGATION /mnt/remote 2>/dev/null | sed 's/^/    /' || true
echo "    render gid: $(getent group render | cut -d: -f3)   (RENDER_GID in .env)"

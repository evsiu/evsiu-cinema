#!/usr/bin/env bash
# evsiu — create (or bring in line) the unprivileged "media" LXC that runs the Docker media stack.
# Idempotent: re-running only fixes what differs. Run on the Proxmox host as root, after host-tuning.sh.
#
#   ./create-lxc.sh --dry-run
#   ./create-lxc.sh --bundle /root/evsiu-cinema        # also copies the repo into the CT at /opt/evsiu
#
# What it sets up (deploy/proxmox/README.md explains each choice):
#   CT $CTID "media": Debian 13, unprivileged, nesting+fuse+keyctl, memory limit + memory.high + swap, 8 cores
#   mp0 /srv/appdata  ZFS subvol on nvme-pool (configs, SQLite)              — Proxmox volume, in vzdump backups
#   mp1 /srv/cache    XFS on a sparse zvol nvme-pool/evsiu-cache (rclone VFS cache, head files) — page-cache friendly
#   mp2 /mnt/media    tank/media over NFS from TrueNAS, mounted on the HOST by the CT's pre-start hook
#   mp3 /mnt/backups  tank/backups over NFS (same)
#   dev0 /dev/dri/renderD128 (gid = the CT's "render" group)   dev1 /dev/net/tun (Gluetun)
#   idmap: CT uid/gid 568 (TrueNAS "apps") = host 568, so NFS files keep their owner; everything else is shifted
#   inside: Docker CE + compose plugin, log rotation, /mnt/remote as a shared mount for rclone
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

CTID=120
CT_HOSTNAME=media
IP=dhcp
GW=${GW:-}                   # only for a static --ip: your router (kept out of git)
BRIDGE=vmbr0
CORES=8
MEM_GB=56
MEM_HIGH_GB=52
SWAP_GB=4
ROOTFS_GB=32
APPDATA_GB=64
CACHE_GB=320
STORAGE=nvme-pool            # Proxmox storage id for rootfs + mp0
ZPOOL=nvme-pool              # ZFS pool for the cache zvol
TRUENAS=${TRUENAS:-${NAS_IP:-}}   # --truenas <NAS_IP> (or NAS_IP=… in the environment); kept out of git
NFS_MEDIA=/mnt/tank/media
NFS_BACKUPS=/mnt/tank/backups
APPS_ID=568
TZ_NAME=America/Phoenix
BUNDLE=
HOST_BASE=/mnt/evsiu
SNIPPETS=/var/lib/vz/snippets

usage() {
  cat <<EOF
usage: $0 [--dry-run] [--ctid N] [--ip dhcp|CIDR] [--gw IP] [--memory-gb N] [--memory-high-gb N] [--swap-gb N]
          [--cores N] [--cache-gb N] [--storage ID] [--zpool NAME] [--truenas IP] [--bundle DIR]
  defaults: ctid $CTID, ip $IP (reserve .91 on the router), memory $MEM_GB GiB (memory.high $MEM_HIGH_GB), swap $SWAP_GB,
            cores $CORES, cache zvol $CACHE_GB GiB on $ZPOOL, rootfs/appdata on storage $STORAGE, NFS from $TRUENAS
  --dry-run   print every change instead of making it
  --bundle    path of the evsiu-cinema repo on the host; copied into the CT as /opt/evsiu
EOF
}

while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY_RUN=1 ;;
    --ctid) CTID=$2; shift ;;
    --ip) IP=$2; shift ;;
    --gw) GW=$2; shift ;;
    --memory-gb) MEM_GB=$2; shift ;;
    --memory-high-gb) MEM_HIGH_GB=$2; shift ;;
    --swap-gb) SWAP_GB=$2; shift ;;
    --cores) CORES=$2; shift ;;
    --cache-gb) CACHE_GB=$2; shift ;;
    --storage) STORAGE=$2; shift ;;
    --zpool) ZPOOL=$2; shift ;;
    --truenas) TRUENAS=$2; shift ;;
    --bundle) BUNDLE=$2; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown option $1" ;;
  esac
  shift
done
need_root
if ! is_proxmox; then
  if [ "$DRY_RUN" = 1 ]; then warn "not a Proxmox host — dry run only"; else die "run this on the Proxmox host"; fi
fi
[ "$MEM_HIGH_GB" -lt "$MEM_GB" ] || die "--memory-high-gb must be below --memory-gb (the kernel reclaims at high, OOM-kills only at max)"
if [ -z "$TRUENAS" ]; then
  if [ "$DRY_RUN" = 1 ]; then TRUENAS="<NAS_IP>"; else die "pass --truenas <the TrueNAS LAN address> (or set NAS_IP)"; fi
fi
[ "$IP" = dhcp ] || [ -n "$GW" ] || die "a static --ip needs --gw <router address>"
CONF=/etc/pve/lxc/$CTID.conf
ct_exists() { [ -f "$CONF" ]; }
ct_running() { pct status "$CTID" 2>/dev/null | grep -q running; }

# ------------------------------------------------------------------ host side: NFS (noauto; the CT hook mounts it)
log "NFS from TrueNAS ($TRUENAS) — mounted by the CT's pre-start hook, after the TrueNAS VM is up"
NFS_OPTS="rw,hard,noatime,nconnect=4,rsize=1048576,wsize=1048576,vers=4.2,noauto,_netdev,nofail"
for pair in "media:$NFS_MEDIA" "backups:$NFS_BACKUPS"; do
  name=${pair%%:*}; export_path=${pair#*:}
  run mkdir -p "$HOST_BASE/$name"
  ensure_line /etc/fstab "$TRUENAS:$export_path $HOST_BASE/$name nfs4 $NFS_OPTS 0 0" || true
done

# ------------------------------------------------------------------ host side: cache zvol (XFS, primarycache=metadata)
log "cache volume: zvol $ZPOOL/evsiu-cache ${CACHE_GB}G (sparse), XFS, at $HOST_BASE/cache"
ZVOL=$ZPOOL/evsiu-cache
DEV=/dev/zvol/$ZVOL
if zfs list -H -o name "$ZVOL" >/dev/null 2>&1; then
  ok "zvol $ZVOL exists"
else
  chg "zfs create $ZVOL"
  # primarycache=metadata: the CT's page cache holds the data; ARC would only cache it twice (deploy/MEMORY.md)
  run zfs create -s -V "${CACHE_GB}G" -o volblocksize=64K -o compression=lz4 -o primarycache=metadata -o secondarycache=none "$ZVOL"
fi
if [ "$DRY_RUN" != 1 ]; then udevadm settle; fi
if [ "$DRY_RUN" = 1 ] || [ "$(blkid -o value -s TYPE "$DEV" 2>/dev/null)" != "xfs" ]; then
  if [ "$DRY_RUN" = 1 ] || [ -z "$(blkid -o value -s TYPE "$DEV" 2>/dev/null)" ]; then chg "mkfs.xfs $DEV"; run mkfs.xfs -L evsiu-cache "$DEV"; else die "$DEV has a non-XFS filesystem — refusing to format it"; fi
else ok "$DEV is XFS"; fi
run mkdir -p "$HOST_BASE/cache"
ensure_line /etc/fstab "$DEV $HOST_BASE/cache xfs noatime,nofail,x-systemd.after=zfs-volume-wait.service 0 0" || true
if [ "$DRY_RUN" != 1 ] && ! mountpoint -q "$HOST_BASE/cache"; then run mount "$HOST_BASE/cache"; fi
for d in rclone heads jellyfin host; do run mkdir -p "$HOST_BASE/cache/$d"; done
run chown -R "$APPS_ID:$APPS_ID" "$HOST_BASE/cache"
run systemctl enable --now fstrim.timer

# ------------------------------------------------------------------ host side: subuid/subgid for the 568 idmap
log "idmap: CT 568 ↔ host 568 (TrueNAS apps user owns tank/media)"
ensure_line /etc/subuid "root:$APPS_ID:1" || true
ensure_line /etc/subgid "root:$APPS_ID:1" || true

# ------------------------------------------------------------------ hookscript (NFS before start)
log "hookscript $SNIPPETS/evsiu-media-hook.sh"
run mkdir -p "$SNIPPETS"
if write_file "$SNIPPETS/evsiu-media-hook.sh" 0755 < "$HERE/media-ct-hook.sh"; then :; fi

# ------------------------------------------------------------------ the container
TEMPLATE=$(pveam list local 2>/dev/null | awk '/debian-13-standard/ {print $1}' | sort -V | tail -1 || true)
if ! ct_exists; then
  if [ -z "$TEMPLATE" ]; then
    log "downloading the Debian 13 template"
    run pveam update
    T=$(pveam available --section system 2>/dev/null | awk '/debian-13-standard/ {print $2}' | sort -V | tail -1 || true)
    [ -n "$T" ] || [ "$DRY_RUN" = 1 ] || die "no debian-13-standard template offered by pveam"
    run pveam download local "${T:-debian-13-standard_13.x_amd64.tar.zst}"
    TEMPLATE="local:vztmpl/${T:-debian-13-standard_13.x_amd64.tar.zst}"
  fi
  NET="name=eth0,bridge=$BRIDGE,firewall=1,ip=$IP"
  [ "$IP" = dhcp ] || NET="$NET,gw=$GW"
  log "creating CT $CTID ($CT_HOSTNAME)"
  chg "pct create $CTID"
  run pct create "$CTID" "$TEMPLATE" --hostname "$CT_HOSTNAME" --unprivileged 1 --ostype debian \
    --features nesting=1,fuse=1,keyctl=1 --cores "$CORES" --memory $((MEM_GB * 1024)) --swap $((SWAP_GB * 1024)) \
    --rootfs "$STORAGE:$ROOTFS_GB" --net0 "$NET" --onboot 1 --startup order=2,up=30 --timezone "$TZ_NAME" \
    --tags evsiu --description "evsiu Media media stack (deploy/proxmox/create-lxc.sh)"
else
  ok "CT $CTID exists"
fi

log "CT $CTID settings"
want_cfg() { # key value — pct set only when the config differs
  local key=$1 val=$2 cur
  cur=$(grep -E "^$key: " "$CONF" 2>/dev/null | head -1 | cut -d' ' -f2- || true)
  if [ "$cur" = "$val" ]; then ok "$key: $val"; else chg "$key: ${cur:-unset} → $val"; run pct set "$CTID" "--$key" "$val"; fi
}
want_cfg memory $((MEM_GB * 1024))
want_cfg swap $((SWAP_GB * 1024))
want_cfg cores "$CORES"
want_cfg features "fuse=1,keyctl=1,nesting=1"
want_cfg hookscript "local:snippets/evsiu-media-hook.sh"
want_cfg onboot 1
want_cfg startup "order=2,up=30"
if grep -qE '^mp0: ' "$CONF" 2>/dev/null; then ok "mp0 present: $(grep -E '^mp0: ' "$CONF")"; else chg "mp0 appdata ${APPDATA_GB}G"; run pct set "$CTID" --mp0 "$STORAGE:$APPDATA_GB,mp=/srv/appdata,backup=1"; fi
want_cfg mp1 "$HOST_BASE/cache,mp=/srv/cache,backup=0"
want_cfg mp2 "$HOST_BASE/media,mp=/mnt/media,backup=0"
want_cfg mp3 "$HOST_BASE/backups,mp=/mnt/backups,backup=0"
want_cfg dev1 "/dev/net/tun"

# raw LXC keys: memory.high (reclaim before OOM) and the 568 idmap
HIGH=$(gib "$MEM_HIGH_GB")
raw_lines=(
  "lxc.cgroup2.memory.high: $HIGH"
  "lxc.idmap: u 0 100000 $APPS_ID"
  "lxc.idmap: g 0 100000 $APPS_ID"
  "lxc.idmap: u $APPS_ID $APPS_ID 1"
  "lxc.idmap: g $APPS_ID $APPS_ID 1"
  "lxc.idmap: u $((APPS_ID + 1)) $((100000 + APPS_ID + 1)) $((65536 - APPS_ID - 1))"
  "lxc.idmap: g $((APPS_ID + 1)) $((100000 + APPS_ID + 1)) $((65536 - APPS_ID - 1))"
)
if [ "$DRY_RUN" != 1 ] && grep -qE '^lxc\.cgroup2\.memory\.high: ' "$CONF" && ! grep -qxF "${raw_lines[0]}" "$CONF"; then
  chg "memory.high → $MEM_HIGH_GB GiB"
  sed -i "s|^lxc\.cgroup2\.memory\.high: .*|${raw_lines[0]}|" "$CONF"
fi
for l in "${raw_lines[@]}"; do ensure_line "$CONF" "$l" || true; done

# ------------------------------------------------------------------ start, render gid, dev0
if [ "$DRY_RUN" != 1 ] && ! ct_running; then log "starting CT $CTID"; run pct start "$CTID"; sleep 5; fi
RENDER_GID=104
if [ "$DRY_RUN" != 1 ]; then
  RENDER_GID=$(pct exec "$CTID" -- getent group render | cut -d: -f3 || true)
  [ -n "$RENDER_GID" ] || { run pct exec "$CTID" -- groupadd -r render; RENDER_GID=$(pct exec "$CTID" -- getent group render | cut -d: -f3); }
fi
log "iGPU: /dev/dri/renderD128 → CT gid $RENDER_GID (the CT's render group)"
cur_dev0=$(grep -E '^dev0: ' "$CONF" 2>/dev/null | cut -d' ' -f2- || true)
want_dev0="/dev/dri/renderD128,gid=$RENDER_GID,mode=0660"
if [ "$cur_dev0" = "$want_dev0" ]; then ok "dev0: $want_dev0"; else chg "dev0: ${cur_dev0:-unset} → $want_dev0"; run pct set "$CTID" --dev0 "$want_dev0"; NEED_RESTART=1; fi
if [ "${NEED_RESTART:-0}" = 1 ] && [ "$DRY_RUN" != 1 ]; then run pct reboot "$CTID"; sleep 8; fi

# ------------------------------------------------------------------ inside the CT: Docker + dirs
log "inside CT $CTID: Docker CE + compose, daemon.json, directories, /mnt/remote shared"
if [ "$DRY_RUN" = 1 ]; then
  printf '    [dry-run] pct push %s %s/lxc-bootstrap.sh /root/lxc-bootstrap.sh && pct exec %s -- bash /root/lxc-bootstrap.sh\n' "$CTID" "$HERE" "$CTID"
else
  run pct push "$CTID" "$HERE/lxc-bootstrap.sh" /root/lxc-bootstrap.sh --perms 0755
  run pct exec "$CTID" -- env APPS_ID="$APPS_ID" bash /root/lxc-bootstrap.sh
fi
if [ -n "$BUNDLE" ]; then
  log "copying $BUNDLE → CT:/opt/evsiu"
  if [ "$DRY_RUN" = 1 ]; then printf '    [dry-run] tar -C %s … | pct exec %s -- tar -x -C /opt/evsiu\n' "$BUNDLE" "$CTID"
  else tar -C "$BUNDLE" --exclude=node_modules --exclude=.git --exclude=test-results -cf - . | pct exec "$CTID" -- sh -c 'mkdir -p /opt/evsiu && tar -x -C /opt/evsiu'; fi
fi

log "done: $CHANGES change(s)$([ "$DRY_RUN" = 1 ] && echo ' (dry run, nothing written)')"
cat <<EOF
    next: put RENDER_GID=$RENDER_GID in /opt/evsiu/deploy/.env, then follow deploy/RUNBOOK.md phase 3.
    check: pct exec $CTID -- ls -l /dev/dri/renderD128 /dev/net/tun /dev/fuse; pct exec $CTID -- df -h /srv/appdata /srv/cache /mnt/media
EOF

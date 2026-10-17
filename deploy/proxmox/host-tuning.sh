#!/usr/bin/env bash
# evsiu — Proxmox host tuning for the shared 96 GB (deploy/MEMORY.md) and the Alder Lake iGPU (deploy/SETTINGS.md).
# Idempotent: every step checks first and only changes what differs. Run on the Proxmox host as root.
#
#   ./host-tuning.sh --dry-run        # show what would change
#   ./host-tuning.sh                  # apply (a reboot is needed once, for i915 enable_guc and the ARC cap at boot)
#
# Steps: ZFS ARC cap (host pools only; TrueNAS has its own ARC inside its VM) · zram swap (lz4) · vm.swappiness ·
# KSM (ksmtuned) · i915 enable_guc=3 (GuC submission + HuC → low-power VDEnc encoders) · intel-gpu-tools/vainfo ·
# evsiu-hoststats (whole-host MemAvailable/PSI for the BFF's memory controller) · checks.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"

ARC_GB=4
ARC_MIN_GB=1
ZRAM_GB=8
SWAPPINESS=10
SKIP_GPU=0
HOSTSTATS_DIR=/mnt/evsiu/cache/host

usage() {
  cat <<EOF
usage: $0 [--dry-run] [--arc-gb N] [--zram-gb N] [--swappiness N] [--skip-gpu] [--hoststats-dir DIR]
  --dry-run        print every change instead of making it (works on any Linux box)
  --arc-gb N       zfs_arc_max for the HOST's pools (rpool + nvme-pool), default $ARC_GB
  --zram-gb N      zram swap size (lz4), default $ZRAM_GB
  --swappiness N   vm.swappiness, default $SWAPPINESS
  --skip-gpu       leave i915 / VA-API alone
  --hoststats-dir  where evsiu-hoststats writes meminfo + PSI every 2 s (default $HOSTSTATS_DIR, on the cache volume)
EOF
}

while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY_RUN=1 ;;
    --arc-gb) ARC_GB=$2; shift ;;
    --zram-gb) ZRAM_GB=$2; shift ;;
    --swappiness) SWAPPINESS=$2; shift ;;
    --skip-gpu) SKIP_GPU=1 ;;
    --hoststats-dir) HOSTSTATS_DIR=$2; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown option $1" ;;
  esac
  shift
done
need_root
if ! is_proxmox; then
  if [ "$DRY_RUN" = 1 ]; then warn "not a Proxmox host — dry run only"; else die "pveversion not found: run this on the Proxmox host"; fi
fi
REBOOT=0
INITRAMFS=0

# ------------------------------------------------------------------ ZFS ARC
log "ZFS ARC cap: ${ARC_GB} GiB (host pools; the guests cache for themselves)"
ARC_MAX=$(gib "$ARC_GB")
ARC_MIN=$(gib "$ARC_MIN_GB")
if write_file /etc/modprobe.d/zfs.conf 0644 <<EOF
# evsiu host-tuning.sh — cap the host ARC so VMs/LXC get the RAM (deploy/MEMORY.md)
options zfs zfs_arc_min=$ARC_MIN zfs_arc_max=$ARC_MAX
EOF
then INITRAMFS=1; fi
if [ -w /sys/module/zfs/parameters/zfs_arc_max ] || [ "$DRY_RUN" = 1 ]; then
  cur=$(cat /sys/module/zfs/parameters/zfs_arc_max 2>/dev/null || echo 0)
  if [ "$cur" != "$ARC_MAX" ]; then
    chg "live zfs_arc_max $cur → $ARC_MAX (ARC shrinks over the next minutes)"
    # min first if it would exceed the new max
    run sh -c "echo $ARC_MIN > /sys/module/zfs/parameters/zfs_arc_min; echo $ARC_MAX > /sys/module/zfs/parameters/zfs_arc_max"
  else ok "live zfs_arc_max already $ARC_MAX"; fi
fi

# ------------------------------------------------------------------ zram swap
log "zram swap: ${ZRAM_GB} GiB lz4, priority 100 (safety net, not a working set)"
if ! dpkg -s zram-tools >/dev/null 2>&1; then chg "apt install zram-tools"; run apt-get install -y zram-tools; else ok "zram-tools installed"; fi
if write_file /etc/default/zramswap 0644 <<EOF
# evsiu host-tuning.sh
ALGO=lz4
SIZE=$((ZRAM_GB * 1024))
PRIORITY=100
EOF
then run systemctl restart zramswap.service; fi
if [ "$DRY_RUN" != 1 ]; then run systemctl enable --now zramswap.service >/dev/null 2>&1 || warn "zramswap.service did not start"; fi

# ------------------------------------------------------------------ sysctl
log "sysctl: swappiness $SWAPPINESS, page-cluster 0 (zram)"
if write_file /etc/sysctl.d/90-evsiu.conf 0644 <<EOF
# evsiu host-tuning.sh — swap only as the last resort; zram reads single pages
vm.swappiness = $SWAPPINESS
vm.page-cluster = 0
EOF
then run sysctl --system >/dev/null; fi

# ------------------------------------------------------------------ KSM
log "KSM (ksmtuned)"
if ! dpkg -s ksm-control-daemon >/dev/null 2>&1; then chg "apt install ksm-control-daemon"; run apt-get install -y ksm-control-daemon; else ok "ksm-control-daemon installed"; fi
if [ "$DRY_RUN" = 1 ] || ! systemctl is-enabled --quiet ksmtuned 2>/dev/null; then run systemctl enable --now ksmtuned; else ok "ksmtuned enabled"; fi
# note: KSM cannot merge the pinned (passthrough) RAM of the TrueNAS and AI VMs; it helps only unpinned guests

# ------------------------------------------------------------------ i915 (Alder Lake iGPU)
if [ "$SKIP_GPU" = 0 ]; then
  log "i915: enable_guc=3 (GuC submission + HuC; HuC is what the low-power HEVC/H.264 encoders need)"
  if write_file /etc/modprobe.d/i915.conf 0644 <<'EOF'
# evsiu host-tuning.sh — Alder Lake: GuC submission + HuC firmware load (Jellyfin docs: Intel low-power encoding)
options i915 enable_guc=3
EOF
  then INITRAMFS=1; REBOOT=1; fi
  for fw in /lib/firmware/i915/adlp_guc_70.bin /lib/firmware/i915/tgl_huc.bin; do
    if ls "$fw"* >/dev/null 2>&1; then ok "firmware $(basename "$fw") present"; else warn "firmware $fw missing — apt install pve-firmware"; fi
  done
  for p in intel-gpu-tools vainfo; do
    if dpkg -s "$p" >/dev/null 2>&1; then ok "$p installed"; else chg "apt install $p"; run apt-get install -y "$p"; fi
  done
  if ! dpkg -s intel-media-va-driver-non-free >/dev/null 2>&1 && ! dpkg -s intel-media-va-driver >/dev/null 2>&1; then
    chg "apt install intel-media-va-driver-non-free (falls back to the free build)"
    run sh -c 'apt-get install -y intel-media-va-driver-non-free || apt-get install -y intel-media-va-driver'
  fi
fi

if [ "$INITRAMFS" = 1 ]; then log "update-initramfs (ZFS root: module options are read from the initramfs)"; run update-initramfs -u -k all; fi

# ------------------------------------------------------------------ evsiu-hoststats
log "evsiu-hoststats: host MemAvailable + PSI → $HOSTSTATS_DIR every 2 s (read-only input for the BFF)"
if write_file /usr/local/sbin/evsiu-hoststats 0755 <<EOF
#!/bin/sh
# evsiu-hoststats — copies whole-host memory signals where the media LXC can read them (deploy/MEMORY.md)
d=$HOSTSTATS_DIR
mkdir -p "\$d"
while :; do
  cat /proc/meminfo > "\$d/.meminfo" && mv -f "\$d/.meminfo" "\$d/meminfo"
  [ -r /proc/pressure/memory ] && cat /proc/pressure/memory > "\$d/.psi" && mv -f "\$d/.psi" "\$d/pressure-memory"
  [ -r /proc/spl/kstat/zfs/arcstats ] && awk '\$1=="size"||\$1=="c_max"{print \$1, \$3}' /proc/spl/kstat/zfs/arcstats > "\$d/.arc" && mv -f "\$d/.arc" "\$d/arc"
  sleep 2
done
EOF
then RESTART_HS=1; else RESTART_HS=0; fi
if write_file /etc/systemd/system/evsiu-hoststats.service 0644 <<EOF
[Unit]
Description=evsiu: publish host memory signals for the media LXC
After=local-fs.target
RequiresMountsFor=$HOSTSTATS_DIR

[Service]
ExecStart=/usr/local/sbin/evsiu-hoststats
Restart=always
RestartSec=5
Nice=10

[Install]
WantedBy=multi-user.target
EOF
then RESTART_HS=1; fi
if [ "$RESTART_HS" = 1 ]; then run systemctl daemon-reload; run systemctl enable evsiu-hoststats.service; run systemctl restart evsiu-hoststats.service || warn "evsiu-hoststats starts once $HOSTSTATS_DIR exists (create-lxc.sh)"; fi

# ------------------------------------------------------------------ checks
log "checks"
if [ -r /proc/pressure/memory ]; then ok "PSI available: $(head -1 /proc/pressure/memory)"; else warn "no /proc/pressure/memory — add psi=1 to the kernel command line (/etc/kernel/cmdline + proxmox-boot-tool refresh)"; fi
if [ -r /proc/spl/kstat/zfs/arcstats ]; then ok "ARC now $(awk '$1=="size"{printf "%.1f GiB", $3/1073741824}' /proc/spl/kstat/zfs/arcstats), max $(awk '$1=="c_max"{printf "%.1f GiB", $3/1073741824}' /proc/spl/kstat/zfs/arcstats)"; fi
if command -v zramctl >/dev/null 2>&1; then zramctl 2>/dev/null | sed 's/^/    /' || true; fi
[ -r /sys/kernel/mm/ksm/pages_sharing ] && ok "KSM pages_sharing: $(cat /sys/kernel/mm/ksm/pages_sharing)"
if [ "$SKIP_GPU" = 0 ]; then
  if [ -r /sys/module/i915/parameters/enable_guc ]; then ok "i915 enable_guc (running kernel): $(cat /sys/module/i915/parameters/enable_guc)"; fi
  if command -v dmesg >/dev/null 2>&1; then dmesg 2>/dev/null | grep -iE 'i915.*(GuC|HuC)' | tail -4 | sed 's/^/    /' || true; fi
  if command -v vainfo >/dev/null 2>&1 && [ -e /dev/dri/renderD128 ]; then
    vainfo --display drm --device /dev/dri/renderD128 2>/dev/null | grep -E 'Driver version|VAProfileHEVCMain10 .*(VLD|EncSliceLP)|VAProfileAV1Profile0 .*VLD|VAProfileH264High .*EncSliceLP' | sed 's/^/    /' || warn "vainfo failed"
  fi
fi
log "done: $CHANGES change(s)$([ "$DRY_RUN" = 1 ] && echo ' (dry run, nothing written)')"
if [ "$REBOOT" = 1 ]; then warn "reboot the host once so i915 loads with enable_guc=3 (the ARC cap is already live)"; fi

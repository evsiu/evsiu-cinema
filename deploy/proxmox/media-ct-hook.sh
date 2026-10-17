#!/usr/bin/env bash
# evsiu — Proxmox hookscript for the media CT (installed as local:snippets/evsiu-media-hook.sh by create-lxc.sh).
# pre-start: wait for the TrueNAS VM's NFS server, then mount tank/media + tank/backups on the HOST so the CT's bind
# mounts (mp2/mp3) are populated. The TrueNAS VM runs on this same host, so fstab cannot do it at boot.
# Refuses to start the CT without the library: the *arrs would otherwise see an empty /mnt/media.
#   Proxmox calls it as: evsiu-media-hook.sh <vmid> <phase>; for testing: evsiu-media-hook.sh --dry-run <vmid> pre-start
set -euo pipefail

DRY_RUN=0
if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  echo "usage: $0 [--dry-run] <vmid> <pre-start|post-start|pre-stop|post-stop>"
  echo "  --dry-run  print the mounts it would make"
  exit 0
fi
if [ "${1:-}" = "--dry-run" ]; then DRY_RUN=1; shift; fi
VMID=${1:-}
PHASE=${2:-}
BASE=/mnt/evsiu
TIMEOUT=${EVSIU_NFS_TIMEOUT:-600}

say() { echo "evsiu-media-hook[$VMID/$PHASE]: $*"; }

mount_nfs() {
  local dir=$1 waited=0
  if mountpoint -q "$dir"; then say "$dir already mounted"; return 0; fi
  if [ "$DRY_RUN" = 1 ]; then say "[dry-run] mount $dir (fstab entry, retried for up to ${TIMEOUT}s)"; return 0; fi
  until mount "$dir" 2>/dev/null; do
    if [ "$waited" -ge "$TIMEOUT" ]; then say "NFS $dir not available after ${TIMEOUT}s — is the TrueNAS VM up?"; return 1; fi
    sleep 10
    waited=$((waited + 10))
  done
  say "mounted $dir after ${waited}s"
}

case "$PHASE" in
  pre-start)
    mount_nfs "$BASE/media"
    mount_nfs "$BASE/backups" || say "backups share missing — continuing (nightly ledger backups will fail until it is back)"
    if [ "$DRY_RUN" = 0 ] && ! mountpoint -q "$BASE/cache"; then mount "$BASE/cache"; fi
    ;;
  post-stop)
    # leave the NFS mounts in place: unmounting while another guest uses them is worse than an idle mount
    ;;
  post-start | pre-stop) ;;
  *) say "unknown phase"; exit 1 ;;
esac
exit 0

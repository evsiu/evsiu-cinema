#!/usr/bin/env bash
# evsiu — Proxmox hookscript for the (future) AI VM with the RTX 3090. A passthrough VM pins ALL of its RAM, so
# before it starts the media CT gives memory back: memory.high first (the kernel reclaims page cache gently), then
# memory.max. After the VM stops, the CT gets its burst room back. deploy/MEMORY.md has the numbers.
#   qm set <ai-vmid> --hookscript local:snippets/evsiu-ai-vm-hook.sh
#   test: evsiu-ai-vm-hook.sh --dry-run <ai-vmid> pre-start
set -euo pipefail

DRY_RUN=0
if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  echo "usage: $0 [--dry-run] <vmid> <pre-start|post-start|pre-stop|post-stop>"
  echo "  --dry-run  print the memory changes it would make"
  echo "  env: MEDIA_CTID (120), MEDIA_MEM_GB_AI_OFF (56), MEDIA_HIGH_GB_AI_OFF (52), MEDIA_MEM_GB_AI_ON (38), MEDIA_HIGH_GB_AI_ON (34)"
  exit 0
fi
if [ "${1:-}" = "--dry-run" ]; then DRY_RUN=1; shift; fi
VMID=${1:-}
PHASE=${2:-}
CT=${MEDIA_CTID:-120}
OFF_MAX=${MEDIA_MEM_GB_AI_OFF:-56}
OFF_HIGH=${MEDIA_HIGH_GB_AI_OFF:-52}
ON_MAX=${MEDIA_MEM_GB_AI_ON:-38}
ON_HIGH=${MEDIA_HIGH_GB_AI_ON:-34}
CG=/sys/fs/cgroup/lxc/$CT

say() { echo "evsiu-ai-vm-hook[$VMID/$PHASE]: $*"; }
run() { if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else "$@"; fi; }
gib() { echo $(( $1 * 1024 * 1024 * 1024 )); }

set_high() { # live memory.high on the running CT + persist it in the CT config
  local bytes
  bytes=$(gib "$1")
  if [ -w "$CG/memory.high" ]; then run sh -c "echo $bytes > $CG/memory.high"; fi
  run sed -i "s|^lxc\.cgroup2\.memory\.high: .*|lxc.cgroup2.memory.high: $bytes|" "/etc/pve/lxc/$CT.conf"
}

case "$PHASE" in
  pre-start)
    say "media CT $CT: memory.high → ${ON_HIGH} GiB, then max → ${ON_MAX} GiB (page cache is reclaimed, nothing is killed)"
    set_high "$ON_HIGH"
    if [ "$DRY_RUN" = 0 ] && [ -r "$CG/memory.current" ]; then
      target=$(gib "$ON_MAX")
      for _ in $(seq 1 60); do
        [ "$(cat "$CG/memory.current")" -lt "$target" ] && break
        sleep 1
      done
    fi
    run pct set "$CT" --memory $((ON_MAX * 1024))
    avail_kb=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
    say "host MemAvailable now $((avail_kb / 1024 / 1024)) GiB"
    ;;
  post-stop)
    say "media CT $CT: memory max → ${OFF_MAX} GiB, high → ${OFF_HIGH} GiB (burst room back)"
    run pct set "$CT" --memory $((OFF_MAX * 1024))
    set_high "$OFF_HIGH"
    ;;
  post-start | pre-stop) ;;
  *) say "unknown phase"; exit 1 ;;
esac
exit 0

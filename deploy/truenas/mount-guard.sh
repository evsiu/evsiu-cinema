#!/bin/bash
# evsiu: containers that are NOT rslave consumers (the Jellyfin catalog app) only see the rclone mount as it was when
# they started. If the mount (re)appeared after Jellyfin started (reboot order, rclone restart), restart Jellyfin once.
# Installed on the NAS as /mnt/apps/appdata/evsiu-ondemand/mount-guard.sh, run every 2 minutes by a TrueNAS cron job
# (Data Protection → Cron Jobs, user root). Logs only when it acts.
M=/mnt/apps/appdata/evsiu-ondemand/mount
LOG=/mnt/apps/appdata/evsiu-ondemand/mount-guard.log
findmnt -t fuse.rclone -no TARGET "$M" > /dev/null 2>&1 || exit 0
timeout 20 ls "$M" > /dev/null 2>&1 || exit 0
for c in ix-jellyfin-jellyfin-1; do
  docker ps -q -f "name=^${c}$" | grep -q . || continue
  if ! docker exec "$c" grep -q " $M fuse.rclone " /proc/mounts 2> /dev/null; then
    echo "$(date '+%F %T') $c does not see the rclone mount: restarting it" >> "$LOG"
    docker restart "$c" > /dev/null 2>&1
  fi
done

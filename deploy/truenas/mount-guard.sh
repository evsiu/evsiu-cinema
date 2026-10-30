#!/bin/bash
# evsiu: every container that bind-mounts the rclone mount (Jellyfin, Radarr, Sonarr, Bazarr, the app) keeps the FUSE endpoint
# it saw when it started. When rclone restarts (a cache-setting change, an update, a crash, reboot order) that endpoint is dead
# for them ("Transport endpoint is not connected": Radarr cannot import, Jellyfin cannot play) until they restart. This
# restarts exactly the containers whose view of the mount is dead — checked with a real `ls`, not /proc/mounts, which still
# lists the stale mount.
# Installed on the NAS as /mnt/apps/appdata/evsiu-ondemand/mount-guard.sh, run every 2 minutes by a TrueNAS cron job
# (Data Protection → Cron Jobs, user root). Logs only when it acts.
M=/mnt/apps/appdata/evsiu-ondemand/mount
LOG=/mnt/apps/appdata/evsiu-ondemand/mount-guard.log
findmnt -t fuse.rclone -no TARGET "$M" > /dev/null 2>&1 || exit 0
timeout 20 ls "$M" > /dev/null 2>&1 || exit 0
for c in $(docker ps --format '{{.Names}}'); do
  case "$c" in evsiu-rclone | evsiu-altmount) continue ;; esac
  docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' "$c" 2> /dev/null | grep -qx "$M" || continue
  if ! timeout 15 docker exec "$c" ls "$M" > /dev/null 2>&1; then
    echo "$(date '+%F %T') $c cannot read the rclone mount: restarting it" >> "$LOG"
    docker restart "$c" > /dev/null 2>&1
  fi
done

#!/usr/bin/env bash
# A copy that is cut off in the middle must end a read with an error, and the mount must go on serving everything else.
# Stock rclone fails this: the read never ends, and the program that asked can't be killed (1 Jan 2027, deploy/rclone).
#   damaged.sh IMAGE            the image, as CI runs it (Docker, /dev/fuse)
#   RCLONE=/path damaged.sh     a program on this computer (root, /dev/fuse)
# Reads run in the background and are only watched: a hung one sits in the kernel, where `timeout` can't end it.
set -euo pipefail
cd "$(dirname "$0")"
IMG=${1:-} PORT=${PORT:-9911} T=$(mktemp -d) C=evsiu-rclone-test
mkdir "$T/m"
export RCLONE_CONFIG_U_TYPE=webdav RCLONE_CONFIG_U_URL=http://127.0.0.1:$PORT/ RCLONE_CONFIG_U_VENDOR=other NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
python3 -I origin.py "$PORT" & origin=$!
# the same reading settings as deploy/home/compose.yml
flags="--vfs-cache-mode full --vfs-read-chunk-size 4M --vfs-read-chunk-streams 8 --buffer-size 64M --vfs-read-ahead 256M --dir-cache-time 1s --poll-interval 0"
if [ -n "$IMG" ]; then
  docker run -d --name $C --network host --cap-add SYS_ADMIN --device /dev/fuse --security-opt apparmor:unconfined \
    -e RCLONE_CONFIG_U_TYPE -e RCLONE_CONFIG_U_URL -e RCLONE_CONFIG_U_VENDOR --entrypoint /bin/sh "$IMG" \
    -c "mkdir -p /m; exec rclone mount U: /m --cache-dir /cache $flags" > /dev/null
  M=/m; in_mount() { docker exec $C "$@"; }
  done_with() { docker logs $C 2>&1 | tail -20; docker rm -f $C > /dev/null 2>&1 || true; kill $origin; }
else
  # shellcheck disable=SC2086
  RCLONE_CONFIG=/dev/null "$RCLONE" mount U: "$T/m" --cache-dir "$T/cache" $flags > "$T/log" 2>&1 & mount=$!
  M=$T/m; in_mount() { "$@"; }
  done_with() { tail -20 "$T/log"; kill -9 $mount $origin; umount -l "$T/m"; rm -rf "$T"; }
fi
trap done_with EXIT
for _ in $(seq 30); do in_mount ls $M/good.mkv > /dev/null 2>&1 && break; sleep 1; done
in_mount ls $M/good.mkv > /dev/null || { echo "the mount didn't come up"; exit 1; }

# read_part FILE FROM_MB COUNT_MB WANT(ok|error): ends within 30 s the way it should
read_part() {
  rm -f "$T/r"
  ( if in_mount dd if="$M/$1" of=/dev/null bs=1M skip="$2" count="$3" 2> /dev/null; then echo ok; else echo error; fi > "$T/r" ) &
  for _ in $(seq 60); do [ -s "$T/r" ] && break; sleep 0.5; done
  got=$(cat "$T/r" 2> /dev/null || true)
  echo "$1 from $2 MB, $3 MB: ${got:-HUNG (30 s)}"
  [ "$got" = "$4" ]
}
read_part bad.mkv 1 8 ok
read_part bad.mkv 18 12 error   # over the damage
read_part good.mkv 0 64 ok      # everything else goes on
sleep 10                        # rclone holds a file back for a moment after an error
read_part bad.mkv 40 20 ok      # and so does the same file past the damage
echo "ok: a damaged copy ends with an error and holds nothing up"

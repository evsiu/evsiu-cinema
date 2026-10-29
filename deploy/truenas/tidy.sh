#!/usr/bin/env bash
# evsiu Media — tidy: keep the library folders free of leftovers, so nothing piles up over time.
#   bash tidy.sh            # DRY RUN: lists what it would move, changes nothing
#   bash tidy.sh --apply    # does it (this is what the daily job runs)
# Run as root on the TrueNAS shell (or from its cron).
#
# Titles themselves are removed by the app's janitor (Settings → Storage on the NAS): finished or unwatched titles leave
# through Radarr / Sonarr, which delete the whole title folder, subtitles included. This script catches what that can't:
#   1. subtitle files (.srt .ass .ssa .sub .idx .vtt) whose video is gone (Bazarr writes them next to the symlink)
#   2. empty folders left behind under movies/ and tv/
#   3. recording folders with no video left (Jellyfin keeps .nfo files after a recording is deleted)
#   4. broken symlinks are only REPORTED (Radarr / Sonarr own them; moving one would make them fetch the title again)
# Nothing is deleted straight away: orphans move to <media>/.tidy-trash/<date>/ and that trash is emptied after 14 days.
set -uo pipefail
APPLY=0; case "${1:-}" in --apply) APPLY=1;; "") ;; *) echo "use no argument (dry run) or --apply"; exit 64;; esac
export APPLY
export MEDIA=${MEDIA:-/mnt/tank/media}
export TRASH_DAYS=${TRASH_DAYS:-14}
export MIN_AGE_H=${MIN_AGE_H:-24}
export RECORDINGS=${RECORDINGS:-/mnt/apps/appdata/jellyfin/data/livetv/recordings}
python3 - <<'PY'
import os, shutil, sys, time

apply_ = os.environ["APPLY"] == "1"
media = os.environ["MEDIA"]
trash_days = int(os.environ["TRASH_DAYS"])
min_age = int(os.environ["MIN_AGE_H"]) * 3600
now = time.time()
stamp = time.strftime("%Y%m%d")
trash = os.path.join(media, ".tidy-trash", stamp)
roots = [os.path.join(media, d) for d in ("movies", "tv")]
SUB = (".srt", ".ass", ".ssa", ".sub", ".idx", ".vtt")
VID = (".mkv", ".mp4", ".m4v", ".avi", ".ts", ".mov", ".wmv", ".webm")

def old_enough(p):
    try:
        return now - os.lstat(p).st_mtime > min_age
    except OSError:
        return False

def move(p, why):
    rel = os.path.relpath(p, media)
    print(("MOVE " if apply_ else "would move ") + rel + "  (" + why + ")")
    if not apply_:
        return
    dest = os.path.join(trash, rel)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.move(p, dest)

orphans = empty = broken = 0
for root in roots:
    if not os.path.isdir(root):
        continue
    for cur, dirs, files in os.walk(root, topdown=False):
        videos = [f for f in files if f.lower().endswith(VID)]
        stems = [os.path.splitext(v)[0].lower() for v in videos]
        for f in files:
            p = os.path.join(cur, f)
            low = f.lower()
            if os.path.islink(p) and not os.path.exists(p):
                broken += 1
                print("broken symlink (left alone): " + os.path.relpath(p, media))
                continue
            if low.endswith(SUB):
                # "Movie (2020).en.srt" belongs to "Movie (2020).mkv": the video's stem must prefix the subtitle's name
                ok = any(low.startswith(s) for s in stems)
                if not ok and old_enough(p):
                    orphans += 1
                    move(p, "no video next to it")
        if cur not in roots:
            try:
                left = os.listdir(cur)
            except OSError:
                left = ["?"]
            if not left and old_enough(cur):
                empty += 1
                print(("RMDIR " if apply_ else "would remove empty folder ") + os.path.relpath(cur, media))
                if apply_:
                    try:
                        os.rmdir(cur)
                    except OSError:
                        pass

rec = os.environ.get("RECORDINGS", "")
recs = 0
if rec and os.path.isdir(rec):
    for name in sorted(os.listdir(rec)):
        d = os.path.join(rec, name)
        if not os.path.isdir(d) or not old_enough(d):
            continue
        has_video = any(f.lower().endswith(VID) for _, _, fs in os.walk(d) for f in fs)
        if not has_video:
            recs += 1
            print(("MOVE " if apply_ else "would move ") + "recordings/" + name + "  (no recording left in it)")
            if apply_:
                dest = os.path.join(trash, "recordings", name)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                shutil.move(d, dest)

purged = 0
tr = os.path.join(media, ".tidy-trash")
if os.path.isdir(tr):
    for d in sorted(os.listdir(tr)):
        p = os.path.join(tr, d)
        try:
            age = now - os.stat(p).st_mtime
        except OSError:
            continue
        if age > trash_days * 86400:
            purged += 1
            print(("PURGE " if apply_ else "would purge ") + ".tidy-trash/" + d)
            if apply_:
                shutil.rmtree(p, ignore_errors=True)

print(f"tidy {'APPLIED' if apply_ else 'dry run'}: {orphans} orphan subtitle file(s), {empty} empty folder(s), {recs} empty recording folder(s), {broken} broken symlink(s) reported, {purged} old trash folder(s) purged")
PY

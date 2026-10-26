#!/usr/bin/env bash
# evsiu Cinema — clean slate: remove every movie and show from the NAS library so cinema.evsiu.com starts empty.
#   bash /mnt/tank/backups/incoming/evsiu-clean-slate.sh            # DRY RUN: counts and sizes, deletes nothing
#   bash /mnt/tank/backups/incoming/evsiu-clean-slate.sh --apply    # asks you to type DELETE ALL, then does it
# Run as root on the TrueNAS shell.
#
# What it removes (through Radarr's and Sonarr's own APIs, so they stay consistent with the files):
#   1. everything waiting in their download queues (and the matching torrents / NZBs in the download client)
#   2. every movie in Radarr and every series in Sonarr, WITH its files on disk (no import exclusion, so any title can
#      be requested again later)
#   3. Seerr's record of those titles and their requests (so nothing shows "Available" for a file that is gone)
# What it leaves alone: posters, backdrops, logos and every image cache; app settings; profiles and their settings;
# indexers; download clients; Jellyfin itself. Jellyfin drops the vanished files on its next library scan.
# A list of every title it removed is written to /mnt/apps/appdata/evsiu-cinema/clean-slate-<time>.json.
# THIS DELETES FILES FOR GOOD (no Recycle Bin). Run the dry run first and read it.
set -uo pipefail
MODE=dry; case "${1:-}" in --apply) MODE=apply;; "") ;; *) echo "use no argument (dry run) or --apply"; exit 64;; esac
export MODE
export APPDATA=${APPDATA:-/mnt/apps/appdata}
export SEERR_URL=${SEERR_URL:-http://127.0.0.1:5055}
export LOGDIR=${LOGDIR:-$APPDATA/evsiu-cinema}
export ASSUME_CONFIRMED=${ASSUME_CONFIRMED:-}   # tests only
python3 - <<'PY'
import json, os, re, sys, time, urllib.request, urllib.error

mode, appdata, seerr_url, logdir = os.environ["MODE"], os.environ["APPDATA"], os.environ["SEERR_URL"], os.environ["LOGDIR"]

def call(base, key, method, path, body=None, timeout=120):
    req = urllib.request.Request(base + path, method=method, headers={"X-Api-Key": key, "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception:
        return 0, None

def arr_key(app):
    try:
        return re.search(r"<ApiKey>(.*?)</ApiKey>", open(f"{appdata}/{app}/config.xml").read()).group(1)
    except Exception:
        return None

def arr_port(app, default):
    try:
        return re.search(r"<Port>(\d+)</Port>", open(f"{appdata}/{app}/config.xml").read()).group(1)
    except Exception:
        return str(default)

gb = lambda b: f"{(b or 0) / 1e9:.1f} GB"
removed = {"radarr": [], "sonarr": [], "seerr": 0, "queue": 0}
plan = []   # (label, app, base, key, kind, items)

print(f"mode: {mode}\n")
for app, port, kind, path in (("radarr", 7878, "movies", "/api/v3/movie"), ("sonarr", 8989, "shows", "/api/v3/series")):
    k = arr_key(app)
    if not k:
        print(f"  {app}: no config found, skipped")
        continue
    base = f"http://127.0.0.1:{arr_port(app, port)}"
    st, items = call(base, k, "GET", path)
    if st != 200 or not isinstance(items, list):
        print(f"  {app}: not answering ({st}), skipped — nothing will be removed from it")
        continue
    st, q = call(base, k, "GET", "/api/v3/queue?page=1&pageSize=1000")
    queue = (q or {}).get("records", []) if st == 200 and isinstance(q, dict) else []
    with_files = [i for i in items if (i.get("sizeOnDisk") or 0) > 0]
    size = sum(i.get("sizeOnDisk") or 0 for i in items)
    print(f"  {app}: {len(items)} {kind} ({len(with_files)} with files on disk, {gb(size)}), {len(queue)} in the download queue")
    for i in sorted(items, key=lambda x: -(x.get("sizeOnDisk") or 0))[:8]:
        print(f"      {i.get('title')} ({i.get('year')}) {gb(i.get('sizeOnDisk'))}")
    if len(items) > 8:
        print(f"      … and {len(items) - 8} more")
    plan.append((app, base, k, kind, path, items, queue))

seerr_key = None
try:
    seerr_key = json.load(open(f"{appdata}/seerr/settings.json"))["main"]["apiKey"]
except Exception:
    pass
seerr_media = []
if seerr_key:
    skip = 0
    while True:
        st, page = call(seerr_url, seerr_key, "GET", f"/api/v1/media?take=100&skip={skip}&filter=all")
        rows = (page or {}).get("results", []) if st == 200 and isinstance(page, dict) else []
        seerr_media += rows
        if len(rows) < 100:
            break
        skip += 100
    print(f"  seerr: {len(seerr_media)} media records (with their requests)")
else:
    print("  seerr: no API key found, its records stay (clear them in Seerr → Settings if titles show Available)")

if not plan and not seerr_media:
    print("\nnothing found to remove")
    sys.exit(0)
if mode == "dry":
    print("\nDRY RUN: nothing was changed. Run again with --apply to remove all of the above.")
    sys.exit(0)

if os.environ.get("ASSUME_CONFIRMED") != "yes":
    print("\nThis deletes the files above for good. Type  DELETE ALL  and press Enter to go ahead, anything else cancels.")
    try:
        ans = open("/dev/tty").readline().strip()
    except Exception:
        ans = ""
    if ans != "DELETE ALL":
        print("cancelled — nothing was changed")
        sys.exit(1)

for app, base, k, kind, path, items, queue in plan:
    if queue:
        ids = [r["id"] for r in queue if "id" in r]
        st, _ = call(base, k, "DELETE", "/api/v3/queue/bulk?removeFromClient=true&blocklist=false", {"ids": ids})
        print(f"  {app}: emptied the download queue ({len(ids)}) → {'ok' if st in (200, 204) else f'HTTP {st}'}")
        removed["queue"] += len(ids)
    failed = 0
    for i in items:
        st, _ = call(base, k, "DELETE", f"{path}/{i['id']}?deleteFiles=true&addImportExclusion=false")
        if st in (200, 204):
            removed[app].append({"title": i.get("title"), "year": i.get("year"), "tmdbId": i.get("tmdbId"), "tvdbId": i.get("tvdbId"), "gb": round((i.get("sizeOnDisk") or 0) / 1e9, 2)})
        else:
            failed += 1
            print(f"      could not remove {i.get('title')} (HTTP {st})")
    print(f"  {app}: removed {len(removed[app])} of {len(items)}" + (f" ({failed} failed — run again)" if failed else ""))

for m in seerr_media:
    st, _ = call(seerr_url, seerr_key, "DELETE", f"/api/v1/media/{m['id']}")
    if st in (200, 204):
        removed["seerr"] += 1
print(f"  seerr: removed {removed['seerr']} of {len(seerr_media)} records")

try:
    os.makedirs(logdir, exist_ok=True)
    out = f"{logdir}/clean-slate-{time.strftime('%Y%m%d-%H%M%S')}.json"
    json.dump(removed, open(out, "w"), indent=1)
    print(f"\nlist of what was removed: {out}")
except Exception as e:
    print(f"\n(could not write the list: {e})")
print("Next: Jellyfin → Dashboard → Libraries → Scan All Libraries (it drops the vanished files), then reload cinema.evsiu.com.")
PY

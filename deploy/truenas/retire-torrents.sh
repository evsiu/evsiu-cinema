#!/usr/bin/env bash
# evsiu Media — switch off the torrent path once Usenet is proven. REVERSIBLE: nothing is deleted.
#   bash /mnt/tank/backups/incoming/evsiu-retire-torrents.sh            # dry run: shows what it would do
#   bash /mnt/tank/backups/incoming/evsiu-retire-torrents.sh --apply    # do it
#   bash /mnt/tank/backups/incoming/evsiu-retire-torrents.sh --undo     # turn everything back on
# Run it ONLY after one title has played end-to-end through Usenet (evsiu-diagnose.sh shows it).
# It (1) disables the torrent download clients in Sonarr / Radarr / Sportarr, (2) disables every torrent indexer in Prowlarr,
# (3) stops the qBittorrent and gluetun (VPN) apps. Files already on disk, the apps' settings and your seeding history stay.
set -uo pipefail
MODE=dry; case "${1:-}" in --apply) MODE=apply;; --undo) MODE=undo;; "") ;; *) echo "use --apply or --undo"; exit 64;; esac
APPDATA=/mnt/apps/appdata
STATE=$APPDATA/evsiu-cinema/retired-torrents.json
command -v midclt > /dev/null || { echo "run this on the TrueNAS shell as root"; exit 1; }
export MODE STATE APPDATA
python3 - <<'PY'
import json, os, re, subprocess, urllib.request, urllib.error
mode, state_path, appdata = os.environ["MODE"], os.environ["STATE"], os.environ["APPDATA"]
state = json.load(open(state_path)) if os.path.exists(state_path) else {"clients": [], "indexers": [], "apps": []}
def xml(app):
    # our custom apps keep config in appdata/<app>; a TrueNAS catalog app (Sportarr) in its ix volume
    for f in (f"{appdata}/{app}/config.xml", f"/mnt/.ix-apps/app_mounts/{app}/storage_entry/config.xml", f"/mnt/.ix-apps/app_mounts/{app}/config/config.xml"):
        if os.path.exists(f): return open(f).read()
    return ""
def key(app):
    m = re.search(r"<ApiKey>(.*)</ApiKey>", xml(app)); return m.group(1) if m else None
def port(app, default):
    m = re.search(r"<Port>(\d+)</Port>", xml(app)); return m.group(1) if m else str(default)
def call(base, k, method, path, body=None):
    req = urllib.request.Request(base + path, method=method, headers={"X-Api-Key": k, "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e: return e.code, None
    except Exception: return 0, None
def say(s): print(("  " if mode == "dry" else "  ") + s)
print(f"mode: {mode}\n")
ARRS = [("sonarr", 8989, "/api/v3"), ("radarr", 7878, "/api/v3"), ("sportarr", 1867, "/api")]
# Sportarr's own API: `type` (DownloadClientType: 0-4 torrent clients, 5 Sabnzbd, 6 NzbGet, 9 NZBdav, ...) and `enabled`, no `protocol`
SPORTARR_USENET = {5, 6, 8, 9, 11, 14}
def proto(app, c): return c.get("protocol") if app != "sportarr" else ("usenet" if c.get("type") in SPORTARR_USENET else "torrent")
def on(app, c): return c.get("enabled" if app == "sportarr" else "enable")
def set_on(app, c, v): c["enabled" if app == "sportarr" else "enable"] = v
for app, dp, api in ARRS:
    k = key(app)
    if not k: continue
    base = f"http://127.0.0.1:{port(app, dp)}"
    st, clients = call(base, k, "GET", f"{api}/downloadclient")
    if st != 200: say(f"{app}: not answering ({st}) — skipped"); continue
    torrent = [c for c in clients if proto(app, c) == "torrent"]
    usenet_on = [c for c in clients if proto(app, c) == "usenet" and on(app, c)]
    if mode != "undo" and not usenet_on:
        say(f"{app}: NO enabled Usenet download client — refusing to disable torrents here"); continue
    for c in torrent:
        want = (mode == "undo" and c["id"] in [x["id"] for x in state["clients"] if x["app"] == app])
        if mode == "undo":
            if want:
                set_on(app, c, True); call(base, k, "PUT", f"{api}/downloadclient/{c['id']}", c); say(f"{app}: re-enabled {c['name']}")
        elif on(app, c):
            if mode == "apply":
                set_on(app, c, False); call(base, k, "PUT", f"{api}/downloadclient/{c['id']}", c)
                state["clients"].append({"app": app, "id": c["id"]})
            say(f"{app}: {'disabled' if mode=='apply' else 'would disable'} torrent client {c['name']}")
pk = key("prowlarr")
if pk:
    base = f"http://127.0.0.1:{port('prowlarr', 9696)}"
    st, idx = call(base, pk, "GET", "/api/v1/indexer")
    if st == 200:
        usenet_on = [i for i in idx if i.get("protocol") == "usenet" and i.get("enable")]
        if mode != "undo" and not usenet_on:
            say("prowlarr: NO enabled Usenet indexer — refusing to disable torrent indexers")
        else:
            for i in idx:
                if i.get("protocol") != "torrent": continue
                if mode == "undo":
                    if i["id"] in state["indexers"]:
                        i["enable"] = True; call(base, pk, "PUT", f"/api/v1/indexer/{i['id']}", i); say(f"prowlarr: re-enabled {i['name']}")
                elif i.get("enable"):
                    if mode == "apply":
                        i["enable"] = False; call(base, pk, "PUT", f"/api/v1/indexer/{i['id']}", i); state["indexers"].append(i["id"])
                    say(f"prowlarr: {'disabled' if mode=='apply' else 'would disable'} torrent indexer {i['name']}")
            if mode != "dry": call(base, pk, "POST", "/api/v1/command", {"name": "ApplicationIndexerSync"})
# stop / start the torrent + VPN apps
out = subprocess.run(["midclt", "call", "app.query"], capture_output=True, text=True).stdout
apps = [a for a in json.loads(out or "[]") if re.search(r"qbit|gluetun", a.get("name", ""), re.I)]
for a in apps:
    n, s = a["name"], a.get("state")
    if mode == "undo":
        if n in state["apps"]:
            subprocess.run(["midclt", "call", "-j", "app.start", n], capture_output=True); say(f"started app {n}")
    elif s in ("RUNNING", "DEPLOYING"):
        if mode == "apply":
            subprocess.run(["midclt", "call", "-j", "app.stop", n], capture_output=True); state["apps"].append(n)
        say(f"{'stopped' if mode=='apply' else 'would stop'} app {n}")
if mode == "apply":
    os.makedirs(os.path.dirname(state_path), exist_ok=True)
    json.dump(state, open(state_path, "w")); os.chmod(state_path, 0o600)
if mode == "undo" and os.path.exists(state_path): os.remove(state_path)
print("\n" + {"dry": "dry run — add --apply to do it", "apply": "done. To go back: --undo", "undo": "torrents are back on"}[mode])
PY

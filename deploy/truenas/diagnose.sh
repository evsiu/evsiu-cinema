#!/usr/bin/env bash
# evsiu Cinema — read-only health check of the request pipeline on TrueNAS (run as root):
#   bash /mnt/tank/backups/incoming/evsiu-diagnose.sh [title]
# Prints indexer / download-client / queue / history state for Sonarr, Radarr and Prowlarr. Never prints a key.
set -uo pipefail
TITLE=${1:-}
APPDATA=/mnt/apps/appdata
key() { sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' "$APPDATA/$1/config.xml" 2>/dev/null; }
export SONARR_KEY RADARR_KEY PROWLARR_KEY TITLE
SONARR_KEY=$(key sonarr); RADARR_KEY=$(key radarr); PROWLARR_KEY=$(key prowlarr)
python3 - <<'PY'
import json, os, urllib.request, urllib.parse
title = os.environ.get("TITLE", "").lower()
def get(base, key, path):
    try:
        req = urllib.request.Request(base + path, headers={"X-Api-Key": key})
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)
    except Exception as e:
        return {"__error__": str(e)[:160]}
def show(name, base, key, ver):
    print(f"\n===== {name} ({base}) =====")
    if not key:
        print("  no API key found in config.xml"); return
    st = get(base, key, f"/api/{ver}/system/status")
    if isinstance(st, dict) and "__error__" in st:
        print("  unreachable:", st["__error__"]); return
    print("  version", st.get("version"))
    for h in get(base, key, f"/api/{ver}/health") or []:
        if isinstance(h, dict): print(f"  HEALTH {h.get('type')}: {h.get('message')}")
    idx = get(base, key, f"/api/{ver}/indexer")
    if isinstance(idx, list):
        print(f"  indexers: {len(idx)} →", ", ".join(f"{i.get('name')}[{i.get('protocol')}{'' if i.get('enableAutomaticSearch', i.get('enable', True)) else ',search-off'}]" for i in idx) or "NONE")
    dc = get(base, key, f"/api/{ver}/downloadclient")
    if isinstance(dc, list):
        print(f"  download clients: {len(dc)} →", ", ".join(f"{c.get('name')}[{c.get('protocol')}{'' if c.get('enable') else ',DISABLED'}]" for c in dc) or "NONE")
    if name == "Prowlarr":
        stat = get(base, key, f"/api/{ver}/indexerstatus")
        if isinstance(stat, list) and stat:
            for s in stat: print(f"  indexer {s.get('indexerId')} disabled until {s.get('disabledTill')} ({s.get('mostRecentFailure')})")
        return
    q = get(base, key, f"/api/{ver}/queue?pageSize=50&includeSeries=true&includeMovie=true")
    recs = q.get("records", []) if isinstance(q, dict) else []
    print(f"  queue: {len(recs)} item(s)")
    for r in recs[:15]:
        t = (r.get("series") or r.get("movie") or {}).get("title") or r.get("title")
        if title and title not in str(t).lower() and title not in str(r.get("title","")).lower(): continue
        msgs = "; ".join(m for s in r.get("statusMessages", []) for m in s.get("messages", []))[:160]
        print(f"   - {t}: {r.get('status')} / {r.get('trackedDownloadState')} {r.get('sizeleft',0)/1e9:.1f} GB left, {r.get('protocol')} via {r.get('downloadClient')} {msgs}")
    h = get(base, key, f"/api/{ver}/history?pageSize=15&sortKey=date&sortDirection=descending&includeSeries=true&includeMovie=true")
    for r in (h.get("records", []) if isinstance(h, dict) else [])[:15]:
        t = (r.get("series") or r.get("movie") or {}).get("title") or r.get("sourceTitle")
        if title and title not in str(t).lower() and title not in str(r.get("sourceTitle","")).lower(): continue
        print(f"   history {r.get('date','')[:16]} {r.get('eventType')}: {str(r.get('sourceTitle'))[:90]}")
    cmds = get(base, key, f"/api/{ver}/command")
    if isinstance(cmds, list):
        for c in [c for c in cmds if "Search" in str(c.get("name"))][-5:]:
            print(f"   search {c.get('name')} {c.get('status')} {str(c.get('message',''))[:100]}")
    if title:
        lib = get(base, key, f"/api/{ver}/series" if name == "Sonarr" else f"/api/{ver}/movie")
        for s in (lib if isinstance(lib, list) else []):
            if title in str(s.get("title", "")).lower():
                stats = s.get("statistics", {})
                print(f"  LIBRARY {s.get('title')} ({s.get('year')}): monitored={s.get('monitored')} status={s.get('status')} files={stats.get('episodeFileCount', s.get('hasFile'))}/{stats.get('episodeCount','')} profile={s.get('qualityProfileId')}")
show("Prowlarr", "http://127.0.0.1:9696", os.environ.get("PROWLARR_KEY", ""), "v1")
show("Sonarr", "http://127.0.0.1:8989", os.environ.get("SONARR_KEY", ""), "v3")
show("Radarr", "http://127.0.0.1:7878", os.environ.get("RADARR_KEY", ""), "v3")
PY

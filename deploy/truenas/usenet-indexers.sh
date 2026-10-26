#!/usr/bin/env bash
# evsiu Cinema — add your Usenet (Newznab) indexers to Prowlarr, test each, and let Prowlarr sync them to Sonarr / Radarr / Sportarr.
# Run as root on TrueNAS:
#   bash /mnt/tank/backups/incoming/evsiu-usenet-indexers.sh            # dry run: shows what it would add
#   bash /mnt/tank/backups/incoming/evsiu-usenet-indexers.sh --apply    # adds them
#
# Your indexer API keys live ONLY in a root-only file (never printed, never in chat):
#   install -m 600 /dev/null /mnt/apps/appdata/evsiu-cinema/indexers.env
#   nano /mnt/apps/appdata/evsiu-cinema/indexers.env      # one line per indexer you joined, KEY=value, e.g.
#       NZBGEEK_KEY=xxxxxxxx
#       NZBFINDER_KEY=xxxxxxxx
# Supported names: NZBGEEK DRUNKENSLUG NZBFINDER NZBPLANET NINJACENTRAL DOGNZB ALTHUB NZBSU USENETCRAWLER
# Prowlarr tests each indexer on save; one that fails is NOT kept. Re-running is safe (existing ones are skipped,
# and a changed key is updated).
set -uo pipefail
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
APPDATA=/mnt/apps/appdata
ENVFILE=${INDEXERS_ENV:-$APPDATA/evsiu-cinema/indexers.env}
export PROWLARR_KEY APPLY PROWLARR_URL ENVFILE
PROWLARR_KEY=$(sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' "$APPDATA/prowlarr/config.xml" 2>/dev/null)
PROWLARR_URL=${PROWLARR_URL:-http://127.0.0.1:9696}
[ -n "$PROWLARR_KEY" ] || { echo "no Prowlarr API key found in $APPDATA/prowlarr/config.xml"; exit 1; }
[ -f "$ENVFILE" ] || { echo "no $ENVFILE yet — create it first (see the top of this script)"; exit 1; }
perm=$(stat -c %a "$ENVFILE" 2>/dev/null); [ "$perm" = "600" ] || echo "note: $ENVFILE should be chmod 600 (it is $perm)"
python3 - <<'PY'
import json, os, re, urllib.request, urllib.error
base, key, apply = os.environ["PROWLARR_URL"], os.environ["PROWLARR_KEY"], os.environ["APPLY"] == "1"

def call(method, path, body=None):
    req = urllib.request.Request(base + path, method=method, headers={"X-Api-Key": key, "Content-Type": "application/json"},
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read())
        except Exception: return e.code, None
    except Exception as e:
        return 0, str(e)[:160]

# env name -> (label, names to look for in Prowlarr's own definition list, generic Newznab fallback URL, good for)
IDX = {
    "NZBGEEK":      ("NZBgeek",       ["nzbgeek"],               "https://api.nzbgeek.info",   "movies, TV, widest all-round coverage"),
    "DRUNKENSLUG":  ("DrunkenSlug",   ["drunkenslug"],           "https://api.drunkenslug.com", "movies, TV (invite-only)"),
    "NZBFINDER":    ("NZBFinder",     ["nzbfinder"],             "https://nzbfinder.ws",       "movies, TV, 4K, anime"),
    "NZBPLANET":    ("NZBPlanet",     ["nzbplanet"],             "https://api.nzbplanet.net",  "movies, TV"),
    "NINJACENTRAL": ("NinjaCentral",  ["ninjacentral"],          "https://ninjacentral.co.za", "movies, TV, hard-to-find"),
    "DOGNZB":       ("DOGnzb",        ["dognzb"],                "https://api.dognzb.cr",      "TV, movies (invite-only)"),
    "ALTHUB":       ("altHUB",        ["althub"],                "https://api.althub.co.za",   "movies, TV, anime"),
    "NZBSU":        ("NZB.su",        ["nzbsu", "nzb.su"],       "https://api.nzb.su",         "movies, TV"),
    "USENETCRAWLER":("Usenet-Crawler",["usenetcrawler"],         "https://www.usenet-crawler.com", "free, small daily API quota"),
}
norm = lambda s: re.sub(r"[^a-z0-9]", "", (s or "").lower())

keys = {}
for line in open(os.environ["ENVFILE"], encoding="utf-8"):
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line: continue
    k, v = line.split("=", 1); v = v.strip().strip("'\"")
    if k.strip().upper().endswith("_KEY") and v: keys[k.strip().upper()[:-4]] = v

st, ver = call("GET", "/api/v1/system/status")
if st != 200:
    print("Prowlarr is not answering:", st, ver); raise SystemExit(1)
print(f"Prowlarr {ver.get('version')}  ({'APPLY' if apply else 'dry run — add --apply to change anything'})\n")
_, have = call("GET", "/api/v1/indexer"); have = have or []
_, schema = call("GET", "/api/v1/indexer/schema"); schema = schema or []
_, profiles = call("GET", "/api/v1/appprofile"); profiles = profiles or []
generic = next((s for s in schema if s.get("implementation") == "Newznab"), None)
unknown = [k for k in keys if k not in IDX]
for k in unknown: print(f"  ignored   {k}_KEY: not a name this script knows")
if not keys:
    print("indexers.env has no *_KEY lines yet — nothing to add."); raise SystemExit(0)

added = updated = failed = would = 0
for env, (label, needles, url, use) in IDX.items():
    if env not in keys: continue
    existing = next((i for i in have if norm(i.get("name")) == norm(label) or any(n in norm(i.get("definitionName")) for n in needles)), None)
    def setkey(body):
        for f in body.get("fields", []):
            if f.get("name") == "apiKey": f["value"] = keys[env]
        return body
    if existing:
        cur = next((f.get("value") for f in existing.get("fields", []) if f.get("name") == "apiKey"), None)
        if cur and cur != "********" and cur == keys[env] and existing.get("enable", True):
            print(f"  have      {label}"); continue
        if not apply: would += 1; print(f"  would update {label} (key or enabled state differs)"); continue
        body = setkey(dict(existing)); body["enable"] = True
        code, resp = call("PUT", f"/api/v1/indexer/{existing['id']}", body)
        if code in (200, 202): updated += 1; print(f"  UPDATED   {label}")
        else: failed += 1; print(f"  FAILED    {label}: could not update ({code})")
        continue
    cand = next((s for s in schema if any(n in norm(s.get("definitionName")) or n in norm(s.get("name")) for n in needles)), None)
    cand = cand or generic
    if not cand:
        print(f"  missing   {label}: this Prowlarr has no Newznab support?!"); continue
    body = setkey({**cand})
    body.update({"name": label, "enable": True, "appProfileId": (profiles[0]["id"] if profiles else 1), "tags": []})
    body.pop("id", None); body.pop("presets", None)
    if cand is generic:
        for f in body.get("fields", []):
            if f.get("name") == "baseUrl": f["value"] = url
    if not apply: would += 1; print(f"  would add {label} — {use}"); continue
    code, resp = call("POST", "/api/v1/indexer", body)   # Prowlarr tests it on save; a failing one is refused
    if code in (200, 201): added += 1; print(f"  ADDED     {label} — {use}")
    else:
        failed += 1
        why = "; ".join(str(e.get("errorMessage", e)) for e in resp)[:160] if isinstance(resp, list) else str(resp)[:160]
        print(f"  FAILED    {label}: {why or code}  (not added — check the key and that your account is active)")
print(f"\n{f'added {added}, updated {updated}, failed their test {failed}' if apply else f'would add/update {would}'}")
if apply:
    call("POST", "/api/v1/command", {"name": "ApplicationIndexerSync"})
    _, now = call("GET", "/api/v1/indexer")
    usenet = [i for i in (now or []) if i.get("protocol") == "usenet" and i.get("enable", True)]
    print(f"Usenet indexers active in Prowlarr: {len(usenet)} → " + ", ".join(sorted(i['name'] for i in usenet)))
    print("Prowlarr is syncing them to Sonarr, Radarr and Sportarr now (give it a minute).")
PY

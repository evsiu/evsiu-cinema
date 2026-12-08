#!/usr/bin/env python3
"""One "Best available (4K first)" quality profile in Radarr and Sonarr, so every title is fetched at the best quality that exists.

Why: until Dec 2026 Seerr's defaults were the 1080p profiles ("HD Bluray + WEB", "WEB-1080p"), so no Dolby Vision, HDR10(+), 4K or
lossless audio ever reached a device, however capable. There are no separate 4K instances on the NAS. Files are virtual (AltMount), so a
4K file costs no disk and imports as fast as a 1080p one; devices that can't show 4K / HDR get a hardware (QSV) conversion from Jellyfin.

The profile is built from the two TRaSH profiles that already exist on the arr (so recyclarr-maintained tiers and penalties carry over):
  Radarr: "UHD Bluray + WEB" (2160p)  +  "HD Bluray + WEB" (1080p fallback)
  Sonarr: "WEB-2160p"                 +  "WEB-1080p"
  * qualities: every quality either of them allows; 2160p always ranks above 1080p (quality decides before scores), so 1080p is
    only taken when no acceptable 4K release exists. Cutoff = the 2160p profile's cutoff; upgrades on (a 1080p fallback is replaced
    when a 4K release appears).
  * scores: the union of both profiles' scores (2160p profile wins on conflicts), then:
      DV (w/o HDR fallback) -10000  Dolby Vision profile 5 has no HDR10 base: green/purple on Samsung TVs, full transcode elsewhere
      DV Boost             +1000  DV with an HDR10 base: DV on Fire TV / Apple TV, the HDR10 base on Samsung
      HDR10+ Boost         +1000  Samsung's dynamic HDR; equal to DV so a DV+HDR10+ hybrid (both) wins
      HDR                   +500  (kept / added)
      TrueHD Atmos 5000 > DTS:X 4500 > DD+ Atmos / Atmos 3000 > TrueHD 2750 > DTS-HD MA 2500 > FLAC/PCM 2250 > DTS-HD HRA 2000 >
      DD+ 1750 > DTS-ES 1500 > DTS 1250 > AAC 1000 > DD 750   (TRaSH audio scores; only where the profile had 0)
  * --remux (Radarr): also allow Remux-2160p and make it the cutoff (40-80 GB, peaks near 80 Mbps: not the default).

  sudo python3 best-quality-profile.py --dry-run        # show what would change
  sudo python3 best-quality-profile.py                  # create / update the profile in both arrs
  sudo python3 best-quality-profile.py --set-default    # ... and make it Seerr's default for new requests (the app follows Seerr)
  sudo python3 best-quality-profile.py --undo           # put Seerr's defaults back from the backup file
The app's own Sonarr adds (single episodes) pick this profile by name when it exists (server/src/pipeline/episodeget.ts pickQualityProfile).
Keys are read from the apps' config.xml / Seerr's settings.json; nothing is printed. Custom formats that already exist are left as they are.
"""
import copy, json, os, re, subprocess, sys, time

DRY = "--dry-run" in sys.argv
REMUX = "--remux" in sys.argv
SET_DEFAULT = "--set-default" in sys.argv
UNDO = "--undo" in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
TRASH = os.environ.get("TRASH_DIR", os.path.join(HERE, "..", "..", "config", "trash"))
APPDATA = os.environ.get("APPDATA_DIR", "/mnt/apps/appdata")
BACKUP = os.path.join(APPDATA, "evsiu-cinema", "best-quality-backup.json")
NAME = "Best available (4K first)"
APPS = {
    "radarr": {"port": 7878, "uhd": "UHD Bluray + WEB", "hd": "HD Bluray + WEB"},
    "sonarr": {"port": 8989, "uhd": "WEB-2160p", "hd": "WEB-1080p"},
}
# vendored TRaSH custom formats (config/trash/<app>-<slug>.json); score None = TRaSH's default, only where the profile has 0
FORCED = {"dv-wo-hdr-fallback": -10000, "dv-boost": 1000, "hdr10plus-boost": 1000}
DEFAULTED = ["hdr", "truehd-atmos", "dts-x", "atmos-undefined", "ddplus-atmos", "truehd", "dts-hd-ma", "flac", "pcm", "dts-hd-hra", "ddplus", "dts-es", "dts", "aac", "dd"]


def call(port, key, method, path, body=None, api="/api/v3"):
    cmd = ["curl", "-s", "-m", "30", "-X", method, "-H", "X-Api-Key: " + key, "-H", "Content-Type: application/json", f"http://localhost:{port}{api}{path}"]
    inp = None
    if body is not None:  # via stdin: a quality profile is too big for an argument list
        cmd += ["--data-binary", "@-"]
        inp = json.dumps(body)
    out = subprocess.run(cmd, input=inp, capture_output=True, text=True).stdout
    return json.loads(out) if out.strip() else None


def arr_key(app):
    return re.search(r"<ApiKey>(.*?)</ApiKey>", open(f"{APPDATA}/{app}/config.xml").read()).group(1)


def item_names(item):
    """the names an item stands for: a group's own name plus its qualities', or one quality's name"""
    if item.get("quality"):
        return {item["quality"]["name"]}
    return {item.get("name", "")} | {q["quality"]["name"] for q in item.get("items", []) if q.get("quality")}


def allowed_names(profile):
    out = set()
    for it in profile["items"]:
        if it.get("allowed"):
            out |= item_names(it)
    return out


def build(uhd, hd, formats_by_name, remux=False):
    """the merged profile (pure: no I/O). formats_by_name: lower-case CF name -> (id, slug or None)."""
    p = copy.deepcopy(uhd)
    p.pop("id", None)
    p["name"] = NAME
    want = allowed_names(uhd) | allowed_names(hd)
    if remux:
        want |= {"Remux-2160p"}
    for it in p["items"]:
        names = item_names(it)
        it["allowed"] = bool(names & want)
        for sub in it.get("items", []):  # groups: Arr reads `allowed` on the group; keep the members consistent
            sub["allowed"] = it["allowed"]
    if remux:
        for it in p["items"]:
            if "Remux-2160p" in item_names(it):
                p["cutoff"] = it["quality"]["id"] if it.get("quality") else it["id"]
    hd_scores = {f["format"]: f["score"] for f in hd.get("formatItems", [])}
    for f in p.get("formatItems", []):
        if not f["score"] and hd_scores.get(f["format"]):
            f["score"] = hd_scores[f["format"]]
    by_id = {f["format"]: f for f in p.get("formatItems", [])}
    for _, (fid, slug, default) in formats_by_name.items():
        if slug is None or fid not in by_id:
            continue
        if slug in FORCED:
            by_id[fid]["score"] = FORCED[slug]
        elif slug in DEFAULTED and not by_id[fid]["score"]:
            by_id[fid]["score"] = default
    p["upgradeAllowed"] = True
    p["minFormatScore"] = 0
    return p


def ensure_formats(app, port, key):
    have = {c["name"].lower(): c for c in call(port, key, "GET", "/customformat")}
    out = {}
    for slug in list(FORCED) + DEFAULTED:
        path = os.path.join(TRASH, f"{app}-{slug}.json")
        want = json.load(open(path))
        default = want.get("trash_scores", {}).get("default", 0)
        cur = have.get(want["name"].lower())
        if cur:
            out[want["name"].lower()] = (cur["id"], slug, default)
            continue
        body = {k: v for k, v in want.items() if k not in ("trash_id", "trash_scores", "trash_description")}
        for sp in body["specifications"]:  # the API wants fields as [{name, value}], TRaSH keeps them as {name: value}
            if isinstance(sp["fields"], dict):
                sp["fields"] = [{"name": k, "value": v} for k, v in sp["fields"].items()]
        if DRY:
            print(app, "custom format", want["name"], "(would be created)")
            continue
        made = call(port, key, "POST", "/customformat", body)
        out[want["name"].lower()] = (made["id"], slug, default)
        print(app, "custom format", want["name"], "created, id", made["id"])
    return out


def seerr_put(app, srv):
    """Seerr's PUT /settings/<app>/<id> rejects `id` in the body (read-only); read back to prove the change took"""
    key, port = seerr()
    body = {k: v for k, v in srv.items() if k != "id"}
    call(port, key, "PUT", f"/settings/{app}/{srv['id']}", body, api="/api/v1")
    now = next((x for x in call(port, key, "GET", f"/settings/{app}", api="/api/v1") if x["id"] == srv["id"]), {})
    if now.get("activeProfileId") != srv["activeProfileId"]:
        sys.exit(f"seerr {app}: the default profile did not change (still {now.get('activeProfileName')})")


def seerr():
    s = json.load(open(f"{APPDATA}/seerr/settings.json"))
    return s["main"]["apiKey"], int(os.environ.get("SEERR_PORT", "5055"))


def set_seerr_default(app, profile_id, backup):
    key, port = seerr()
    for srv in call(port, key, "GET", f"/settings/{app}", api="/api/v1"):
        if srv.get("is4k") or not srv.get("isDefault"):
            continue
        backup.setdefault(app, {"id": srv["id"], "activeProfileId": srv["activeProfileId"], "activeProfileName": srv["activeProfileName"]})
        srv["activeProfileId"], srv["activeProfileName"] = profile_id, NAME
        if DRY:
            print("seerr", app, srv["name"], "default profile would be", NAME)
        else:
            seerr_put(app, srv)
            print("seerr", app, srv["name"], "default profile ->", NAME, "(was", backup[app]["activeProfileName"] + ")")


def undo():
    b = json.load(open(BACKUP))
    key, port = seerr()
    for app, old in b.items():
        for srv in call(port, key, "GET", f"/settings/{app}", api="/api/v1"):
            if srv["id"] == old["id"]:
                srv["activeProfileId"], srv["activeProfileName"] = old["activeProfileId"], old["activeProfileName"]
                if not DRY:
                    seerr_put(app, srv)
                print("seerr", app, "default profile back to", old["activeProfileName"])


def main():
    if UNDO:
        return undo()
    backup = json.load(open(BACKUP)) if os.path.exists(BACKUP) else {}
    for app, c in APPS.items():
        port, key = c["port"], arr_key(app)
        profiles = {p["name"]: p for p in call(port, key, "GET", "/qualityprofile")}
        if c["uhd"] not in profiles or c["hd"] not in profiles:
            print(app, "missing", c["uhd"], "or", c["hd"], "- skipped")
            continue
        formats = ensure_formats(app, port, key)
        if not DRY:  # new custom formats appear in every profile's formatItems only after they exist: read again
            profiles = {p["name"]: p for p in call(port, key, "GET", "/qualityprofile")}
        p = build(profiles[c["uhd"]], profiles[c["hd"]], formats, remux=REMUX and app == "radarr")
        cur = profiles.get(NAME)
        if cur:
            p["id"] = cur["id"]
        print(app, NAME, "allows", sorted(allowed_names(p)))
        print(app, NAME, "scores", ", ".join(f"{f['name']}:{f['score']}" for f in p.get("formatItems", []) if f["score"]))
        if DRY:
            print(app, NAME, "would be", "updated" if cur else "created")
            pid = cur["id"] if cur else -1
        else:
            saved = call(port, key, "PUT" if cur else "POST", f"/qualityprofile/{cur['id']}" if cur else "/qualityprofile", p)
            pid = saved["id"]
            print(app, NAME, "updated" if cur else "created", "id", pid)
        if SET_DEFAULT:
            set_seerr_default(app, pid, backup)
    if SET_DEFAULT and not DRY and backup:
        if not os.path.exists(BACKUP):
            json.dump(backup, open(BACKUP, "w"), indent=1)
            print("backup of Seerr's old defaults:", BACKUP)


if __name__ == "__main__":
    main()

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
  * --anime (Sonarr): also "Best available (anime)", Seerr's anime default (Edison, 8 Dec 2026). Most anime is made in 1080p, so a
    "2160p" anime release is usually an upscale with Japanese audio only, and with 2160p ranked above 1080p it beat the 1080p release
    carrying both dubs (Frieren S01E01). Here the allowed 1080p and 2160p qualities share ONE group, so custom-format scores decide:
    a real 4K release wins on its HDR / DV / audio scores, an upscale loses on "Upscaled". Dual audio scored 0 since 9 Dec (was +1000).

  sudo python3 best-quality-profile.py --dry-run        # show what would change
  sudo python3 best-quality-profile.py                  # create / update the profile in both arrs
  sudo python3 best-quality-profile.py --set-default    # ... and make it Seerr's default for new requests (the app follows Seerr)
  sudo python3 best-quality-profile.py --anime --set-default   # ... plus the anime profile as Seerr's anime default
  sudo python3 best-quality-profile.py --undo           # put Seerr's defaults back from the backup file
The app's own Sonarr adds (single episodes) pick this profile by name when it exists (server/src/pipeline/episodeget.ts pickQualityProfile).
Keys are read from the apps' config.xml / Seerr's settings.json; nothing is printed. Custom formats that already exist are left as they are.
"""
import copy, json, os, re, subprocess, sys, time

DRY = "--dry-run" in sys.argv
REMUX = "--remux" in sys.argv
SET_DEFAULT = "--set-default" in sys.argv
UNDO = "--undo" in sys.argv
ANIME = "--anime" in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
TRASH = os.environ.get("TRASH_DIR", os.path.join(HERE, "..", "..", "config", "trash"))
APPDATA = os.environ.get("APPDATA_DIR", "/mnt/apps/appdata")
BACKUP = os.path.join(APPDATA, "evsiu-cinema", "best-quality-backup.json")
NAME = "Best available (4K first)"
ANIME_NAME = "Best available (anime)"
# stays 0 (it was +1000 on 8-9 Dec): the app itself puts Japanese + English copies first at equal quality (22 Dec, release-rank.ts
# preferBoth); a score here would trade quality for the dub and make Sonarr replace files already in the library
DUAL_SLUG, DUAL_SCORE = "dual-audio", 0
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


def build_anime(best, dual_id):
    """the anime profile from the built 4K-first one (pure): every allowed 1080p / 2160p quality in one group at the top tier
    (scores decide between them), the cutoff on that group, Dual audio scored DUAL_SCORE"""
    p = copy.deepcopy(best)
    p.pop("id", None)
    p["name"] = ANIME_NAME
    tier = lambda it: it.get("allowed") and any(re.search(r"1080p|2160p", n) for n in item_names(it))
    merged = [it for it in p["items"] if tier(it)]
    if len(merged) > 1:
        members = []
        for it in merged:
            members += it["items"] if it.get("items") else [{"quality": it["quality"], "items": [], "allowed": True}]
        for m in members:
            m["allowed"] = True
        gid = max([1000] + [it.get("id", 0) for it in p["items"] if not it.get("quality")]) + 1
        group = {"id": gid, "name": "1080p / 2160p", "allowed": True, "items": members}
        old_ids = {it["quality"]["id"] if it.get("quality") else it["id"] for it in merged}
        last = max(i for i, it in enumerate(p["items"]) if it in merged)
        p["items"] = [group if i == last else it for i, it in enumerate(p["items"]) if i == last or it not in merged]
        if p.get("cutoff") in old_ids:
            p["cutoff"] = gid
    for f in p.get("formatItems", []):
        if f["format"] == dual_id:
            f["score"] = DUAL_SCORE
    return p


def ensure_formats(app, port, key, slugs=None):
    have = {c["name"].lower(): c for c in call(port, key, "GET", "/customformat")}
    out = {}
    for slug in slugs or (list(FORCED) + DEFAULTED):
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


def seerr_put(app, srv, pre="active"):
    """Seerr's PUT /settings/<app>/<id> rejects `id` in the body (read-only); read back to prove the change took"""
    key, port = seerr()
    body = {k: v for k, v in srv.items() if k != "id"}
    call(port, key, "PUT", f"/settings/{app}/{srv['id']}", body, api="/api/v1")
    now = next((x for x in call(port, key, "GET", f"/settings/{app}", api="/api/v1") if x["id"] == srv["id"]), {})
    if now.get(pre + "ProfileId") != srv[pre + "ProfileId"]:
        sys.exit(f"seerr {app}: the {pre} profile did not change (still {now.get(pre + 'ProfileName')})")


def seerr():
    s = json.load(open(f"{APPDATA}/seerr/settings.json"))
    return s["main"]["apiKey"], int(os.environ.get("SEERR_PORT", "5055"))


def set_seerr_default(app, profile_id, backup, anime=False):
    key, port = seerr()
    pre, name = ("activeAnime", ANIME_NAME) if anime else ("active", NAME)
    for srv in call(port, key, "GET", f"/settings/{app}", api="/api/v1"):
        if srv.get("is4k") or not srv.get("isDefault"):
            continue
        backup.setdefault(app + ("_anime" if anime else ""), {"id": srv["id"], "activeProfileId": srv.get(pre + "ProfileId"), "activeProfileName": srv.get(pre + "ProfileName"), "anime": anime})
        srv[pre + "ProfileId"], srv[pre + "ProfileName"] = profile_id, name
        if anime:
            if DRY:
                print("seerr", app, srv["name"], "anime profile would be", name)
            else:
                seerr_put(app, srv, pre)
                print("seerr", app, srv["name"], "anime profile ->", name)
            continue
        if DRY:
            print("seerr", app, srv["name"], "default profile would be", NAME)
        else:
            seerr_put(app, srv)
            print("seerr", app, srv["name"], "default profile ->", NAME, "(was", backup[app]["activeProfileName"] + ")")


def undo():
    b = json.load(open(BACKUP))
    key, port = seerr()
    for name, old in b.items():
        app, pre = name.removesuffix("_anime"), "activeAnime" if old.get("anime") else "active"
        for srv in call(port, key, "GET", f"/settings/{app}", api="/api/v1"):
            if srv["id"] == old["id"]:
                srv[pre + "ProfileId"], srv[pre + "ProfileName"] = old["activeProfileId"], old["activeProfileName"]
                if not DRY:
                    seerr_put(app, srv, pre)
                print("seerr", app, pre, "profile back to", old["activeProfileName"])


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
        if ANIME and app == "sonarr":
            dual = ensure_formats(app, port, key, [DUAL_SLUG])
            dual_id = next(iter(dual.values()), (-1,))[0]
            if not DRY:
                profiles = {x["name"]: x for x in call(port, key, "GET", "/qualityprofile")}
                p = dict(profiles[NAME])
            a = build_anime(p, dual_id)
            cur = profiles.get(ANIME_NAME)
            if cur:
                a["id"] = cur["id"]
            print(app, ANIME_NAME, "items", [sorted(item_names(i)) for i in a["items"] if i.get("allowed")], "cutoff", a["cutoff"])
            if DRY:
                aid = cur["id"] if cur else -1
            else:
                aid = call(port, key, "PUT" if cur else "POST", f"/qualityprofile/{cur['id']}" if cur else "/qualityprofile", a)["id"]
                print(app, ANIME_NAME, "updated" if cur else "created", "id", aid)
            if SET_DEFAULT:
                set_seerr_default(app, aid, backup, anime=True)
    if SET_DEFAULT and not DRY and backup:
        old = json.load(open(BACKUP)) if os.path.exists(BACKUP) else {}
        if any(k not in old for k in backup):  # the first value seen for each key is the one undo puts back
            json.dump({**backup, **old}, open(BACKUP, "w"), indent=1)
            print("backup of Seerr's old defaults:", BACKUP)


if __name__ == "__main__":
    main()

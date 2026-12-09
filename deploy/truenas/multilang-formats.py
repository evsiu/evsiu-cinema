#!/usr/bin/env python3
"""Multi-language custom formats for Radarr and Sonarr, scored 0 since 9 Dec 2026.
Edison (9 Dec): titles play in their original language (subtitles in the profile's language come from Bazarr), and the release picked
is the fastest one at full quality in that language, so more languages earn nothing any more: SCORES is 0 (the formats stay, to see
the tags in the arrs' release lists). MULTILANG_SCORES=on restores the old +25 / +10.
Old text: prefer releases with more audio / subtitle languages, without ever trading away quality.
Creates two custom formats ("Multi-audio", "Multi-subs") in Radarr and Sonarr (from config/*-cf-multi-*.json) and gives
them a small positive score in every quality profile. Quality order still decides first, and the TRaSH tier scores
(1600-1800 per group) are far larger than +25 / +10, so a multi-language release only wins between otherwise equal ones.
  sudo python3 multilang-formats.py            # apply (idempotent)
  sudo python3 multilang-formats.py --dry-run
Keys are read from the apps' config.xml. Run on the NAS; undo = delete the two formats in Settings -> Custom Formats."""
import json, os, re, subprocess, sys

DRY = "--dry-run" in sys.argv
HERE = os.path.dirname(os.path.abspath(__file__))
CFG = os.environ.get("CFG_DIR", os.path.join(HERE, "..", "..", "config"))
APPDATA = os.environ.get("APPDATA_DIR", "/mnt/apps/appdata")
SCORES = {"multi-audio": 25, "multi-subs": 10} if os.environ.get("MULTILANG_SCORES") == "on" else {"multi-audio": 0, "multi-subs": 0}
APPS = (("radarr", 7878), ("sonarr", 8989))


def call(port, key, method, path, body=None):
    cmd = ["curl", "-s", "-m", "30", "-X", method, "-H", "X-Api-Key: " + key, "-H", "Content-Type: application/json", f"http://localhost:{port}/api/v3{path}"]
    inp = None
    if body is not None:  # via stdin: a quality profile is too big for an argument list
        cmd += ["--data-binary", "@-"]
        inp = json.dumps(body)
    out = subprocess.run(cmd, input=inp, capture_output=True, text=True).stdout
    return json.loads(out) if out.strip() else None


def main():
    for app, port in APPS:
        key = re.search(r"<ApiKey>(.*?)</ApiKey>", open(f"{APPDATA}/{app}/config.xml").read()).group(1)
        have = {c["name"].lower(): c for c in call(port, key, "GET", "/customformat")}
        ids = {}
        for slug in SCORES:
            want = json.load(open(os.path.join(CFG, f"{app}-cf-{slug}.json")))
            for sp in want["specifications"]:  # the API wants fields as [{name, value}], the files keep them as {name: value}
                if isinstance(sp["fields"], dict):
                    sp["fields"] = [{"name": k, "value": v} for k, v in sp["fields"].items()]
            cur = have.get(want["name"].lower())
            if cur:
                want["id"] = cur["id"]
                if not DRY:
                    call(port, key, "PUT", f"/customformat/{cur['id']}", want)
                ids[slug] = cur["id"]
            elif DRY:
                ids[slug] = -1
            else:
                ids[slug] = call(port, key, "POST", "/customformat", want)["id"]
            print(app, want["name"], "id", ids[slug], "(exists)" if cur else "(new)")
        for prof in call(port, key, "GET", "/qualityprofile"):
            items = prof.get("formatItems", [])
            changed = False
            for slug, score in SCORES.items():
                for it in items:
                    if it["format"] == ids[slug] and it["score"] != score:
                        it["score"] = score
                        changed = True
            if changed and not DRY:
                call(port, key, "PUT", f"/qualityprofile/{prof['id']}", prof)
            print(app, "profile", prof["name"], "updated" if changed else "unchanged")


if __name__ == "__main__":
    main()

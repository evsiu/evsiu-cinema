#!/usr/bin/env python3
"""Bazarr: as many subtitle languages and free sources as possible, applied through Bazarr's own settings API.
  sudo python3 bazarr-languages.py            # run on the NAS (idempotent)
What it does:
  - enables 18 more languages (48 in all) and adds them to the "Everything" profile (id 2), which the app puts a title on while
    somebody looks for another language
  - gives new titles profile 1 (English), and moves the titles that are here to it: Bazarr takes a title's languages in no fixed
    order, so all 48 for one film used up OpenSubtitles.com's 20 downloads a day before English had its turn (30 Dec 2026).
    The app itself asks for the other languages people here watch in. Needs an app version with shared/subs/online.ts
  - enables the free providers that need no account (list below); drops yifysubtitles (its TLS is broken), gives subf2m the
    user-agent it refuses to run without
  - turns adaptive searching off (a title only lives for days: no back-off), keeps the 6-hourly search of what's missing
  - turns Bazarr's post-processing OFF. It used to POST Jellyfin /Library/Refresh after every subtitle: a new 4K movie gets
    10-20 subtitles in its first minutes, and each call cancelled and restarted the WHOLE library scan (13 full scans in
    3 h on 9 Dec), which slowed the new title's own pick-up. Jellyfin's real-time monitor (on for every library, 3 s
    delay) already adds each .srt to its title within seconds, one folder refresh per burst.
Accounts it can NOT create (do these yourself in Bazarr -> Settings -> Providers): OpenSubtitles.com (username + password),
SubDL (API key from subdl.com), Addic7ed, Podnapisi-like sites that need a login. Subtitles are small (~50 KB each) and live
next to the title's symlink, so Radarr / Sonarr deleting the title folder removes them; tidy.sh sweeps any strays."""
import json, re, subprocess, urllib.parse

CONF = "/mnt/apps/appdata/bazarr/config/config.yaml"
EXTRA_LANGS = "bg hr sr sk sl ms fa ca lt lv et bn ta is gl sq mk bs".split()
FREE_PROVIDERS = ("napiprojekt subsynchro subtitlecat wizdom hosszupuska yavkanet subsunacs subssabbz titrari subtitrarinoi "
                  "soustitreseu subs4free subs4series greeksubs greeksubtitles").split()
DROP_PROVIDERS = {"yifysubtitles"}
# OpenSubtitles.com answers every request of this install with an error until a working login is entered, and Bazarr then
# retries it (5 s waits, 5 times) inside every search, which holds every other provider up. Set KEEP_OPENSUBTITLES=1 (or
# remove this line) after fixing the login in Bazarr -> Settings -> Providers.
import os
if os.environ.get("KEEP_OPENSUBTITLES") != "1":
    DROP_PROVIDERS = DROP_PROVIDERS | {"opensubtitlescom", "opensubtitles"}
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout


def main():
    key = re.search(r"^\s*apikey:\s*(\S+)", open(CONF).read(), re.M).group(1)

    def get(path):
        return json.loads(sh(["curl", "-s", "-m", "60", "-H", "X-API-KEY: " + key, "http://localhost:6767/api" + path]))

    enabled = [x["code2"] for x in get("/system/languages") if x.get("enabled")]
    langs = enabled + [c for c in EXTRA_LANGS if c not in enabled]
    profiles = get("/system/languages/profiles")
    for p in profiles:
        if p["profileId"] != 2:
            continue
        have = {i["language"] for i in p["items"]}
        nid = max(i["id"] for i in p["items"])
        for c in langs:
            if c not in have:
                nid += 1
                p["items"].append({"id": nid, "language": c, "audio_exclude": "False", "audio_only_include": "False", "hi": "False", "forced": "False"})
    providers = [p["name"] for p in get("/providers")["data"] if p["name"] not in DROP_PROVIDERS]
    providers += [p for p in FREE_PROVIDERS if p not in providers]
    form = [("languages-enabled", c) for c in langs] + [("languages-profiles", json.dumps(profiles))]
    form += [("settings-general-enabled_providers", p) for p in providers]
    form += [("settings-general-adaptive_searching", "false"), ("settings-subf2m-user_agent", UA)]
    form += [("settings-general-use_postprocessing", "false"), ("settings-general-postprocessing_cmd", "")]
    form += [(f"settings-general-{k}_default_profile", "1") for k in ("serie", "movie")]
    open("/tmp/bazarr-settings.body", "w").write(urllib.parse.urlencode(form))
    out = sh(["curl", "-s", "-m", "120", "-w", " HTTP %{http_code}", "-X", "POST", "-H", "X-API-KEY: " + key, "--data-binary", "@/tmp/bazarr-settings.body", "http://localhost:6767/api/system/settings"])
    for kind, idname, param in (("movies", "radarrId", "radarrid"), ("series", "sonarrSeriesId", "seriesid")):
        for x in get(f"/{kind}?start=0&length=-1")["data"]:
            if x.get("profileId") == 2:
                sh(["curl", "-s", "-m", "30", "-X", "POST", "-H", "X-API-KEY: " + key, f"http://localhost:6767/api/{kind}?{param}={x[idname]}&profileid=1"])
    # start a search for what is missing now instead of waiting for the 6-hourly one
    for task in ("wanted_search_missing_subtitles_movies", "wanted_search_missing_subtitles_series"):
        r = sh(["curl", "-s", "-m", "30", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-H", "X-API-KEY: " + key, "-d", "taskid=" + task, "http://localhost:6767/api/system/tasks"])
        print(f"task {task} -> HTTP {r}")
    print(f"{len(langs)} languages, {len(providers)} providers ->{out}")


if __name__ == "__main__":
    main()

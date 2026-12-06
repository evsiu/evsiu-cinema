#!/usr/bin/env python3
"""Bazarr: as many subtitle languages and free sources as possible, applied through Bazarr's own settings API.
  sudo python3 bazarr-languages.py            # run on the NAS (idempotent)
What it does:
  - enables 18 more languages (48 in all) and adds them to the "Everything" profile (id 2) that every title uses
  - enables the free providers that need no account (list below); drops yifysubtitles (its TLS is broken), gives subf2m the
    user-agent it refuses to run without
  - turns adaptive searching off (a title only lives for days: no back-off), keeps the 6-hourly search of what's missing
  - after every downloaded subtitle asks Jellyfin to scan, so the new track shows up in the player's menu at once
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
def nas_ip():
    """this NAS's LAN address: $NAS_IP, else NAS_IP in evsiu-cinema's app.env (kept out of git), else the default route's"""
    if os.environ.get("NAS_IP"):
        return os.environ["NAS_IP"]
    try:
        for line in open("/mnt/apps/appdata/evsiu-cinema/app.env"):
            if line.startswith("NAS_IP="):
                return line.split("=", 1)[1].strip()
    except OSError:
        pass
    m = re.search(r" src ([0-9.]+)", subprocess.run(["ip", "-4", "route", "get", "1.1.1.1"], capture_output=True, text=True).stdout)
    return m.group(1) if m else "127.0.0.1"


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
    jf_key = next((l.split("=", 1)[1] for l in sh(["docker", "inspect", "evsiu-cinema", "--format", "{{range .Config.Env}}{{println .}}{{end}}"]).splitlines() if l.startswith("JELLYFIN_API_KEY=")), "")
    form = [("languages-enabled", c) for c in langs] + [("languages-profiles", json.dumps(profiles))]
    form += [("settings-general-enabled_providers", p) for p in providers]
    form += [("settings-general-adaptive_searching", "false"), ("settings-subf2m-user_agent", UA)]
    if jf_key:
        cmd = f"curl -s -m10 -o /dev/null -X POST -H 'Authorization: MediaBrowser Token=\"{jf_key}\"' http://{nas_ip()}:8096/Library/Refresh"
        form += [("settings-general-use_postprocessing", "true"), ("settings-general-postprocessing_cmd", cmd), ("settings-general-use_postprocessing_threshold", "false")]
    open("/tmp/bazarr-settings.body", "w").write(urllib.parse.urlencode(form))
    out = sh(["curl", "-s", "-m", "120", "-w", " HTTP %{http_code}", "-X", "POST", "-H", "X-API-KEY: " + key, "--data-binary", "@/tmp/bazarr-settings.body", "http://localhost:6767/api/system/settings"])
    # start a search for what is missing now instead of waiting for the 6-hourly one
    for task in ("wanted_search_missing_subtitles_movies", "wanted_search_missing_subtitles_series"):
        r = sh(["curl", "-s", "-m", "30", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", "-H", "X-API-KEY: " + key, "-d", "taskid=" + task, "http://localhost:6767/api/system/tasks"])
        print(f"task {task} -> HTTP {r}")
    print(f"{len(langs)} languages, {len(providers)} providers ->{out}")


if __name__ == "__main__":
    main()

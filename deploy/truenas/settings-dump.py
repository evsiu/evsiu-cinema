#!/usr/bin/env python3
"""Read-only: every setting of Edison's server that a friend's install could also have, as JSON on stdout.

Compared with what deploy/home + deploy/setup give a friend (deploy/PARITY.md). It only reads: docker inspect, the apps' own GET
endpoints and their config files. Nothing is saved, changed or restarted. Passwords, keys, tokens, accounts, addresses and profile
names are replaced by "***" before anything is printed.

  sudo python3 settings-dump.py > settings.json
"""
import json, os, re, subprocess, sys, urllib.request

APPDATA = os.environ.get("APPDATA_DIR", "/mnt/apps/appdata")
SECRET = re.compile(r"pass|passwd|secret|token|api_?key|apikey|key_override|^key$|_key$|user_?name|^user$|_user$|email|cookie|jwt|salt|hash|account|webhook|topic|auth_?key|sessionid|serial|deviceid|machineid|clientid|^aud$|_aud$|team_domain|zip|latitude|longitude", re.I)
ADDRESS = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d+)?\b")
LONGID = re.compile(r"\b[0-9a-fA-F]{20,}\b|\b[A-Za-z0-9_\-]{36,}\b")
MAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
errors = []


def clean(v, key=""):
    if isinstance(v, dict):
        # the *arrs keep fields as {name, value}: the name says whether the value is private
        if "name" in v and "value" in v:
            return {"name": v["name"], "value": clean(v["value"], str(v["name"]))}
        return {k: clean(x, k) for k, x in v.items()}
    if isinstance(v, list):
        return [clean(x, key) for x in v]
    if isinstance(v, bool) or v is None:
        return v
    if SECRET.search(key):
        return "***" if v not in ("", 0) else v
    if isinstance(v, str):
        v = re.sub(r"([?&](?:apikey|key|token|r)=)[^&\s]+", r"\1***", v, flags=re.I)
        return LONGID.sub("***", MAIL.sub("***", ADDRESS.sub("<ip>", v)))
    return v


def sh(*cmd, timeout=40):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout).stdout


def part(name, fn):
    try:
        return fn()
    except Exception as e:  # one service that doesn't answer must not hide the others
        errors.append(f"{name}: {type(e).__name__}: {clean(str(e))[:160]}")
        return None


def get(url, headers):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=40) as r:
        return json.loads(r.read().decode() or "null")


def containers():
    out = {}
    for n in sh("docker", "ps", "--format", "{{.Names}}").split():
        c = json.loads(sh("docker", "inspect", n))[0]
        h, cfg = c["HostConfig"], c["Config"]
        env = dict(e.split("=", 1) for e in cfg.get("Env") or [] if "=" in e)
        out[n] = {
            "image": cfg["Image"], "cmd": cfg.get("Cmd"), "entrypoint": cfg.get("Entrypoint"), "env": env,
            "mem_limit": h.get("Memory"), "cpus": h.get("NanoCpus"), "cpu_shares": h.get("CpuShares"), "shm": h.get("ShmSize"),
            "ulimits": h.get("Ulimits"), "tmpfs": h.get("Tmpfs"), "restart": h.get("RestartPolicy", {}).get("Name"), "init": h.get("Init"),
            "devices": [d.get("PathInContainer") for d in h.get("Devices") or []], "network": h.get("NetworkMode"),
            "oom_score_adj": h.get("OomScoreAdj"), "sysctls": h.get("Sysctls"),
            "mounts": [[m.get("Destination"), m.get("Propagation"), m.get("RW")] for m in c.get("Mounts") or []],
        }
    return out


def yaml_file(path):
    import yaml
    return yaml.safe_load(open(path))


def arr_key(app):
    return re.search(r"<ApiKey>(.*?)</ApiKey>", open(f"{APPDATA}/{app}/config.xml").read()).group(1)


def arr(app, port, ver, paths):
    h = {"X-Api-Key": arr_key(app)}
    return {p: part(f"{app} {p}", lambda p=p: get(f"http://127.0.0.1:{port}/api/{ver}/{p}", h)) for p in paths}


ARR = ["system/status", "config/mediamanagement", "config/naming", "config/downloadclient", "config/indexer", "config/host", "delayprofile", "downloadclient",
       "indexer", "qualityprofile", "qualitydefinition", "notification", "rootfolder", "remotepathmapping", "importlist", "metadata", "tag"]


def slim_arr(d):
    """the parts that are a choice: a profile's allowed qualities and its non-zero scores, a client's filled fields"""
    for p in d.get("qualityprofile") or []:
        p["formatItems"] = {f["name"]: f["score"] for f in p.get("formatItems") or [] if f["score"]}
        p["items"] = [i["quality"]["name"] if i.get("quality") else {i.get("name"): [q["quality"]["name"] for q in i["items"]]} for i in p.get("items") or [] if i.get("allowed")]
    for k in ("downloadclient", "indexer", "notification", "importlist", "metadata", "applications", "indexerproxy"):
        for x in d.get(k) or []:
            x["fields"] = [{"name": f.get("name"), "value": f.get("value")} for f in x.get("fields") or [] if f.get("value") not in (None, "", [])]
            for junk in ("infoLink", "message", "presets", "capabilities", "indexerUrls", "legacyUrls", "description"):
                x.pop(junk, None)
    if d.get("qualitydefinition"):
        d["qualitydefinition"] = {q["title"]: [q.get("minSize"), q.get("preferredSize"), q.get("maxSize")] for q in d["qualitydefinition"]}
    return d


def jellyfin(env):
    key = env.get("JELLYFIN_API_KEY")
    if not key:
        return None
    h = {"Authorization": f'MediaBrowser Token="{key}"'}
    g = lambda p: part("jellyfin " + p, lambda: get("http://127.0.0.1:8096" + p, h))
    users = g("/Users") or []
    tasks = g("/ScheduledTasks") or []
    return {
        "info": {k: v for k, v in (g("/System/Info") or {}).items() if k in ("Version", "HasPendingRestart")},
        "configuration": g("/System/Configuration"), "encoding": g("/System/Configuration/encoding"), "network": g("/System/Configuration/network"),
        "livetv": g("/System/Configuration/livetv"),
        "libraries": [{k: f.get(k) for k in ("Name", "Locations", "CollectionType", "LibraryOptions")} for f in g("/Library/VirtualFolders") or []],
        "plugins": [[p.get("Name"), p.get("Version"), p.get("Status")] for p in g("/Plugins") or []],
        "tasks": {t.get("Key"): t.get("Triggers") for t in tasks},
        "users": [{"admin": (u.get("Policy") or {}).get("IsAdministrator"), "policy": u.get("Policy"), "configuration": u.get("Configuration")} for u in users],
    }


def seerr():
    s = json.load(open(f"{APPDATA}/seerr/settings.json"))
    return {k: s.get(k) for k in ("main", "jellyfin", "radarr", "sonarr", "public", "jobs", "network", "metadataSettings")}


def seerr_users():
    s = json.load(open(f"{APPDATA}/seerr/settings.json"))
    r = get("http://127.0.0.1:5055/api/v1/user?take=100", {"X-Api-Key": s["main"]["apiKey"]})
    return [{k: u.get(k) for k in ("permissions", "movieQuotaLimit", "movieQuotaDays", "tvQuotaLimit", "tvQuotaDays")} for u in r["results"]]


def bazarr_profiles():
    k = yaml_file(f"{APPDATA}/bazarr/config/config.yaml")["auth"]["apikey"]
    return get("http://127.0.0.1:6767/api/system/languages/profiles", {"X-API-KEY": k})


def bazarr_config():
    c = yaml_file(f"{APPDATA}/bazarr/config/config.yaml")
    # the providers' own sections are accounts: only the ones that say how Bazarr works
    return {k: c.get(k) for k in ("general", "radarr", "sonarr", "subsync", "subf2m", "embeddedsubtitles", "proxy", "translator", "log")}


def app_files():
    """names and sizes only of what was put beside the services by hand"""
    out = {}
    for d in ("jellyfin/evsiu-ffmpeg", "_ops", "evsiu-ondemand", "evsiu-cinema"):
        p = f"{APPDATA}/{d}"
        out[d] = sorted(f for f in os.listdir(p) if ".bak" not in f) if os.path.isdir(p) else None
    f = f"{APPDATA}/jellyfin/evsiu-ffmpeg/ffmpeg"
    out["ffmpeg_sha1"] = sh("sha1sum", f).split(" ")[0][:12] if os.path.exists(f) else None
    return out


def host():
    keys = ["net.ipv4.tcp_congestion_control", "net.core.default_qdisc", "net.core.rmem_max", "net.core.wmem_max", "net.ipv4.tcp_rmem", "net.ipv4.tcp_wmem",
            "net.ipv4.tcp_slow_start_after_idle", "net.ipv4.tcp_notsent_lowat", "vm.swappiness", "vm.dirty_ratio", "vm.max_map_count", "fs.inotify.max_user_watches", "fs.inotify.max_user_instances"]
    return {"sysctl": {k: sh("sysctl", "-n", k).strip() for k in keys},
            "cron": [[c.get("description"), c.get("schedule"), c.get("enabled")] for c in json.loads(sh("midclt", "call", "cronjob.query") or "[]")]}


def main():
    boxes = part("docker", containers) or {}
    app_env = (boxes.get("evsiu-cinema") or {}).get("env", {})
    out = {
        "containers": boxes, "host": part("host", host), "files": part("files", app_files),
        "altmount": part("altmount", lambda: yaml_file(f"{APPDATA}/evsiu-ondemand/altmount/config.yaml")),
        "radarr": part("radarr", lambda: slim_arr(arr("radarr", 7878, "v3", ARR))),
        "sonarr": part("sonarr", lambda: slim_arr(arr("sonarr", 8989, "v3", ARR + ["releaseprofile"]))),
        "prowlarr": part("prowlarr", lambda: slim_arr(arr("prowlarr", 9696, "v1", ["indexer", "applications", "appprofile", "indexerproxy", "config/host", "tag", "downloadclient"]))),
        "bazarr": part("bazarr", bazarr_config), "bazarr_profiles": part("bazarr profiles", bazarr_profiles),
        "seerr": part("seerr", seerr), "seerr_users": part("seerr users", seerr_users),
        "jellyfin": part("jellyfin", lambda: jellyfin(app_env)),
    }
    out = clean(out)
    out["errors"] = errors
    json.dump(out, sys.stdout, indent=1, sort_keys=True)


if __name__ == "__main__":
    main()

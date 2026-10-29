#!/usr/bin/env bash
# evsiu on-demand — read-only health check of the "evsiu-ondemand" app and its wiring (run as root in System → Shell):
#   bash /mnt/tank/backups/incoming/ondemand-diagnose-r1.sh
# Changes nothing. It signs in where an API needs it and runs the apps' own "Test" calls (download clients, NNTP
# provider, FlareSolverr proxy), which do not save anything. Never prints a key or password.
set -uo pipefail
echo "evsiu on-demand diagnose r1 (2026-10-17)"
APPS=${OD_APPS_ROOT:-/mnt/apps}
TANK=${OD_TANK_ROOT:-/mnt/tank}
APPDATA=$APPS/appdata
BASE=$APPDATA/evsiu-ondemand
MOUNT=$BASE/mount
MEDIA=$TANK/media
ENVF=$BASE/ondemand.env

say() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
ok() { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; }
info() { printf '       %s\n' "$*"; }
getkey() { [ -f "$2" ] && sed -n "s/^$1=//p" "$2" | tail -1 || true; }
cname() { docker ps --format '{{.Names}}' --filter "label=com.docker.compose.service=$1" | head -1; }

[ "$(id -u)" = 0 ] || { echo "run as root (sudo -i first)"; exit 1; }

say "Host"
if [ -c /dev/fuse ]; then ok "/dev/fuse"; else bad "/dev/fuse missing"; fi
holder=$(findmnt -no TARGET --target "$BASE" 2>/dev/null | head -1)
prop=$(findmnt -no PROPAGATION --target "$BASE" 2>/dev/null | head -1)
if [ "${prop%%,*}" = shared ]; then ok "propagation of $holder: $prop"; else bad "propagation of $holder: ${prop:-?} (must be shared; the installer can fix it)"; fi
if findmnt -t fuse.rclone -no TARGET "$MOUNT" > /dev/null 2>&1; then
  if timeout 20 ls "$MOUNT" > /dev/null 2>&1; then ok "rclone mount at $MOUNT: $(timeout 20 ls "$MOUNT" | wc -l) top-level entries"; else bad "$MOUNT is mounted but not listable (Transport endpoint is not connected? restart evsiu-rclone)"; fi
else
  bad "no rclone mount at $MOUNT (docker logs evsiu-rclone)"
fi
[ -d "$BASE/rclone-cache" ] && info "VFS cache: $(du -sh "$BASE/rclone-cache" 2>/dev/null | cut -f1) used of 60G max; apps pool free: $(df -h --output=avail "$BASE" | tail -1 | tr -d ' ')"
if [ -d "$MEDIA/.altmount" ]; then
  for d in movies tv; do
    [ -d "$MEDIA/$d" ] || continue
    if [ "$(stat -c %d "$MEDIA/$d")" = "$(stat -c %d "$MEDIA/.altmount")" ]; then ok "$MEDIA/$d and the import folder share a filesystem (imports are renames)"; else bad "$MEDIA/$d is a separate dataset: imports copy whole files"; fi
  done
  info "symlinks waiting in the import folder: $(timeout 30 find "$MEDIA/.altmount/completed" -type l 2>/dev/null | wc -l)"
  broken=$(timeout 120 find "$MEDIA/movies" "$MEDIA/tv" -maxdepth 4 -xtype l 2>/dev/null | wc -l)
  if [ "$broken" = 0 ]; then ok "no broken library symlinks (movies, tv)"; else bad "$broken broken library symlink(s): their target is gone from the mount (AltMount health repairs or Maintainerr removes them)"; fi
fi

say "Containers"
for c in evsiu-altmount evsiu-rclone evsiu-flaresolverr evsiu-maintainerr evsiu-cleanuparr; do
  s=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} restarts={{.RestartCount}}' "$c" 2>/dev/null)
  if [[ $s == running* ]] && [[ $s != *unhealthy* ]]; then ok "$c $s"; else bad "$c ${s:-not found}"; fi
done
for svc in radarr sonarr jellyfin evsiu-cinema; do
  n=$(cname "$svc"); [ -n "$n" ] || n=$(docker ps --format '{{.Names}}' | grep -x "$svc" | head -1)
  [ -n "$n" ] || { info "$svc: no container"; continue; }
  p=$(docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$MOUNT\"}}{{.Propagation}}{{end}}{{end}}" "$n" 2>/dev/null)
  if timeout 20 docker exec "$n" ls "$MOUNT" > /dev/null 2>&1; then ok "$n lists $MOUNT (propagation ${p:-none})"; else bad "$n cannot list $MOUNT (propagation ${p:-not mounted})"; fi
done

say "APIs"
export RADARR_KEY SONARR_KEY PROWLARR_KEY AM_KEY AM_USER AM_PASS QB_USER QB_PASS CL_USER CL_PASS AM_PORT MT_PORT CL_PORT FS_PORT
x() { sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' "$APPDATA/$1/config.xml" 2>/dev/null | head -1; }
RADARR_KEY=$(x radarr); SONARR_KEY=$(x sonarr); PROWLARR_KEY=$(x prowlarr)
AM_KEY=$(getkey ALTMOUNT_API_KEY "$ENVF"); AM_USER=$(getkey ALTMOUNT_ADMIN_USER "$ENVF"); AM_PASS=$(getkey ALTMOUNT_ADMIN_PASSWORD "$ENVF")
QB_USER=$(getkey QBIT_USER "$ENVF"); QB_PASS=$(getkey QBIT_PASSWORD "$ENVF"); CL_USER=$(getkey CLEANUPARR_USER "$ENVF"); CL_PASS=$(getkey CLEANUPARR_PASSWORD "$ENVF")
hp() { docker inspect -f "{{range \$p, \$b := .HostConfig.PortBindings}}{{if eq \$p \"$2/tcp\"}}{{(index \$b 0).HostPort}}{{end}}{{end}}" "$1" 2>/dev/null; }
AM_PORT=$(hp evsiu-altmount 8080); MT_PORT=$(hp evsiu-maintainerr 6246); CL_PORT=$(hp evsiu-cleanuparr 11011); FS_PORT=$(hp evsiu-flaresolverr 8191)
python3 - <<'PY'
# (OD_*_URL override the addresses: the sandbox test points them at its contract fakes)
import json, os, urllib.request, urllib.error, urllib.parse
E = os.environ.get
G, R, N = '\033[32mOK\033[0m  ', '\033[31mFAIL\033[0m', '    '
def p(mark, msg): print('  %s %s' % (mark, msg))
class C:
    def __init__(s, base, h=None): s.base, s.h, s.ck = base, dict(h or {}), {}
    def r(s, m, path, body=None, form=None, q=None):
        url = s.base + path + ('?' + urllib.parse.urlencode(q) if q else '')
        h, data = dict(s.h), None
        if body is not None: data, h['Content-Type'] = json.dumps(body).encode(), 'application/json'
        if form is not None: data, h['Content-Type'] = urllib.parse.urlencode(form).encode(), 'application/x-www-form-urlencoded'
        if s.ck: h['Cookie'] = '; '.join('%s=%s' % kv for kv in s.ck.items())
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h, method=m), timeout=20) as resp:
                st, t, hd = resp.status, resp.read().decode('utf-8', 'replace'), resp.headers
        except urllib.error.HTTPError as e:
            st, t, hd = e.code, e.read().decode('utf-8', 'replace'), e.headers
        for c in hd.get_all('Set-Cookie') or []:
            k, _, v = c.split(';', 1)[0].partition('=')
            s.ck[k.strip()] = v.strip()
        try: b = json.loads(t)
        except ValueError: b = t
        return st, b
    def get(s, path, **kw): return s.r('GET', path, **kw)
    def post(s, path, **kw): return s.r('POST', path, **kw)
def guard(name, fn):
    try: fn()
    except Exception as e: p(R, '%s unreachable: %s' % (name, str(e)[:120]))

def altmount():
    c = C(E('OD_ALTMOUNT_URL') or 'http://127.0.0.1:%s' % (E('AM_PORT') or '3000'))
    st, _ = c.get('/live'); p(G if st == 200 else R, 'AltMount /live (HTTP %s)' % st)
    st, v = c.get('/sabnzbd/api', q={'mode': 'version', 'output': 'json', 'apikey': E('AM_KEY', '')})
    p(G if isinstance(v, dict) and v.get('version') else R, 'AltMount SABnzbd API with the *arrs\' key: %s' % (v.get('version') if isinstance(v, dict) else st))
    st, _ = c.post('/api/auth/login', body={'username': E('AM_USER', ''), 'password': E('AM_PASS', '')})
    if st != 200: p(R, 'AltMount admin login (HTTP %s)' % st); return
    st, h = c.get('/api/system/health'); d = (h or {}).get('data') or {}
    p(G if d.get('status') == 'healthy' else R, 'AltMount system health: %s' % d.get('status'))
    for k, comp in (d.get('components') or {}).items():
        if comp.get('status') != 'healthy': p(N, '  %s: %s %s' % (k, comp.get('status'), comp.get('message', '')))
    st, cfg = c.get('/api/config'); cfg = (cfg or {}).get('data') or {}
    imp = cfg.get('import') or {}
    p(G if imp.get('import_strategy') == 'SYMLINK' else R, 'import: %s into %s, mount_path %s' % (imp.get('import_strategy'), imp.get('import_dir'), cfg.get('mount_path')))
    for pr in cfg.get('providers') or []:
        p(N, 'provider %s:%s tls=%s connections=%s enabled=%s' % (pr.get('host'), pr.get('port'), pr.get('tls'), pr.get('max_connections'), pr.get('enabled')))
    st, q = c.get('/api/queue/stats')
    if st == 200: p(N, 'queue: %s' % json.dumps((q or {}).get('data'))[:200])

def arr(name, port):
    key = E(name.upper() + '_KEY', '')
    if not key: p(R, '%s: no API key in config.xml' % name); return
    c = C(E('OD_%s_URL' % name.upper()) or 'http://127.0.0.1:%s' % port, {'X-Api-Key': key})
    st, s = c.get('/api/v3/system/status'); p(G if st == 200 else R, '%s %s' % (name, (s or {}).get('version') if isinstance(s, dict) else st))
    st, dcs = c.get('/api/v3/downloadclient')
    for d in sorted(dcs if isinstance(dcs, list) else [], key=lambda d: d.get('priority', 99)):
        ts, tb = c.post('/api/v3/downloadclient/test', body=d)
        msg = '' if ts == 200 else ' - ' + '; '.join(x.get('errorMessage', '') for x in tb) if isinstance(tb, list) else ''
        p(G if ts == 200 else R, '%s client "%s" (%s, priority %s%s) test%s' % (name, d.get('name'), d.get('protocol'), d.get('priority'), '' if d.get('enable') else ', DISABLED', msg[:200]))
    st, idx = c.get('/api/v3/indexer'); idx = idx if isinstance(idx, list) else []
    u = sum(1 for i in idx if i.get('protocol') == 'usenet'); t = sum(1 for i in idx if i.get('protocol') == 'torrent')
    p(G if u else R, '%s indexers: %d torrent, %d Usenet' % (name, t, u))
    st, dps = c.get('/api/v3/delayprofile')
    for dp in dps if isinstance(dps, list) else []:
        if not dp.get('tags'):
            act = dp.get('preferredProtocol') == 'usenet' and u > 0
            p(G if act else R, '%s delay profile: prefer %s, torrent delay %s min -> Usenet-first %s' % (name, dp.get('preferredProtocol'), dp.get('torrentDelay'), 'ACTIVE' if act else 'NOT active'))
    st, maps = c.get('/api/v3/remotepathmapping')
    for m in maps if isinstance(maps, list) else []: p(N, '%s remote path %s %s -> %s' % (name, m.get('host'), m.get('remotePath'), m.get('localPath')))
    st, q = c.get('/api/v3/queue', q={'pageSize': 50})
    for r in (q.get('records') if isinstance(q, dict) else None) or []:
        if r.get('trackedDownloadState') in ('importPending', 'importBlocked', 'failedPending') or r.get('trackedDownloadStatus') == 'warning':
            msgs = '; '.join(m for s in r.get('statusMessages') or [] for m in s.get('messages') or [])[:160]
            p(R, '%s stuck: %s [%s via %s] %s' % (name, str(r.get('title'))[:70], r.get('trackedDownloadState'), r.get('downloadClient'), msgs))
    st, hs = c.get('/api/v3/health')
    for h in hs if isinstance(hs, list) else []: p(N, '%s health %s: %s' % (name, h.get('type'), h.get('message')))

def prowlarr():
    c = C(E('OD_PROWLARR_URL') or 'http://127.0.0.1:9696', {'X-Api-Key': E('PROWLARR_KEY', '')})
    st, prox = c.get('/api/v1/indexerproxy')
    for x in prox if isinstance(prox, list) else []:
        host = next((f.get('value') for f in x.get('fields') or [] if f.get('name') == 'host'), '?')
        ts, _ = c.post('/api/v1/indexerproxy/test', body=x)
        p(G if ts == 200 else R, 'Prowlarr proxy "%s" -> %s test' % (x.get('name'), host))
    st, idx = c.get('/api/v1/indexer'); idx = idx if isinstance(idx, list) else []
    u = [i.get('name') for i in idx if i.get('protocol') == 'usenet']
    p(G if u else R, 'Prowlarr indexers: %d torrent, %d Usenet %s' % (sum(1 for i in idx if i.get('protocol') == 'torrent'), len(u), ', '.join(u)))
    off = [i.get('name') for i in idx if not i.get('enable')]
    if off: p(N, 'disabled: %s' % ', '.join(off))
    st, hs = c.get('/api/v1/health')
    for h in hs if isinstance(hs, list) else []: p(N, 'Prowlarr health %s: %s' % (h.get('type'), h.get('message')))

def qbit():
    c = C(E('OD_QBIT_URL') or 'http://127.0.0.1:8095')
    if E('QB_USER') and E('QB_PASS'): c.post('/api/v2/auth/login', form={'username': E('QB_USER'), 'password': E('QB_PASS')})
    st, pr = c.get('/api/v2/app/preferences')
    if st != 200: p(R, 'qBittorrent preferences (HTTP %s: login not stored? run the installer with --qbit)' % st); return
    p(G if pr.get('excluded_file_names_enabled') else R, 'qBittorrent excluded names: %s' % ' '.join((pr.get('excluded_file_names') or '').split('\n'))[:120])
    p(N, 'qBittorrent seeding: ratio %s (%s), %s min (%s), action %s (0 = stop, then Sonarr/Radarr remove)' % (pr.get('max_ratio'), pr.get('max_ratio_enabled'), pr.get('max_seeding_time'), pr.get('max_seeding_time_enabled'), pr.get('max_ratio_act')))

def maintainerr():
    c = C(E('OD_MAINTAINERR_URL') or 'http://127.0.0.1:%s' % (E('MT_PORT') or '6246'))
    st, s = c.get('/api/settings'); p(G if st == 200 else R, 'Maintainerr media server: %s' % ((s or {}).get('media_server_type') if isinstance(s, dict) else st))
    st, gs = c.get('/api/rules')
    for g in gs if isinstance(gs, list) else []:
        cid = g.get('collectionId')
        n = '?'
        if cid:
            st2, media = c.get('/api/collections/media/', q={'collectionId': cid})
            n = len(media) if isinstance(media, list) else '?'
        p(N, 'rule group "%s": %s, %s, %s in collection' % (g.get('name'), 'active' if g.get('isActive') else 'inactive', 'DELETE after %s d' % (g.get('collection') or {}).get('deleteAfterDays', '?') if g.get('arrAction') == 0 else 'action %s (4 = preview)' % g.get('arrAction'), n))

def cleanuparr():
    c = C(E('OD_CLEANUPARR_URL') or 'http://127.0.0.1:%s' % (E('CL_PORT') or '11011'))
    st, r = c.post('/api/auth/login', body={'username': E('CL_USER', ''), 'password': E('CL_PASS', '')})
    if st != 200 or not isinstance(r, dict) or not r.get('tokens'): p(R, 'Cleanuparr login (HTTP %s)' % st); return
    c.h['Authorization'] = 'Bearer ' + r['tokens']['accessToken']
    st, mb = c.get('/api/configuration/malware_blocker')
    if isinstance(mb, dict): p(G if mb.get('enabled') else R, 'Cleanuparr malware blocker: %s, Sonarr %s, Radarr %s' % (mb.get('enabled'), (mb.get('sonarr') or {}).get('enabled'), (mb.get('radarr') or {}).get('enabled')))
    st, qc = c.get('/api/configuration/queue_cleaner')
    if isinstance(qc, dict): p(G if qc.get('enabled') else R, 'Cleanuparr queue cleaner: %s, failed-import strikes %s' % (qc.get('enabled'), (qc.get('failedImport') or {}).get('maxStrikes')))
    for k in ('stall', 'slow'):
        st, rs = c.get('/api/queue-rules/%s' % k)
        p(N, 'Cleanuparr %s rules: %s' % (k, ', '.join(x.get('name', '?') for x in rs) if isinstance(rs, list) else st))

def flaresolverr():
    st, v = C('http://127.0.0.1:%s' % (E('FS_PORT') or '8191')).get('/')
    p(G if st == 200 else R, 'FlareSolverr: %s' % ((v or {}).get('msg') if isinstance(v, dict) else st))

for name, fn in (('AltMount', altmount), ('Radarr', lambda: arr('radarr', 7878)), ('Sonarr', lambda: arr('sonarr', 8989)), ('Prowlarr', prowlarr),
                 ('FlareSolverr', flaresolverr), ('qBittorrent', qbit), ('Maintainerr', maintainerr), ('Cleanuparr', cleanuparr)):
    print('\n  -- %s' % name); guard(name, fn)
PY
echo
echo "  Logs: docker logs --tail 50 evsiu-altmount | evsiu-rclone | evsiu-cleanuparr | evsiu-maintainerr"

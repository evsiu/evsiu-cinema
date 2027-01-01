#!/usr/bin/env bash
# evsiu on-demand layer for TrueNAS SCALE 25.10 — AltMount (Usenet → WebDAV, SABnzbd API), an rclone FUSE mount of it,
# FlareSolverr, Maintainerr and Cleanuparr as the TrueNAS custom app "evsiu-ondemand", then Radarr / Sonarr / Prowlarr /
# qBittorrent / Cleanuparr / Maintainerr configured through their APIs. Nothing new is stored permanently: a title in
# the library is a symlink into the mount, played straight from Usenet through rclone's bounded (60 GB, 12 h) NVMe cache.
#
# Run as root in System → Shell (after `sudo -i`, then `bash`). Copy this file into \\<NAS_IP>\backups\incoming
# under a NEW name each revision (OneDrive keeps stale copies of reused names), e.g. ondemand-install-r1.sh:
#   bash /mnt/tank/backups/incoming/ondemand-install-r1.sh            first install / re-run (idempotent)
#   bash … --usenet     re-enter the Usenet provider          bash … --qbit   re-enter the qBittorrent login
#   bash … --arm        switch the Maintainerr rules from preview ("Do nothing") to "delete after 1 day"
# It asks before it changes another app's compose (ix-arr), shows the diff and keeps a backup (ROLLBACK.txt).
# It never prints a secret: credentials are typed at hidden prompts (Shift+Insert pastes) and kept in
# /mnt/apps/appdata/evsiu-ondemand/ondemand.env (0600); existing API keys are read from the apps' own config files.
set -euo pipefail
REV="r1 (2026-10-17)"
echo "evsiu on-demand installer $REV"

APPS=${OD_APPS_ROOT:-/mnt/apps}
TANK=${OD_TANK_ROOT:-/mnt/tank}
APPDATA=$APPS/appdata
BASE=$APPDATA/evsiu-ondemand
MOUNT=$BASE/mount
CACHE=$BASE/rclone-cache
MEDIA=$TANK/media
IMPORT_HOST=$MEDIA/.altmount/completed
ENVF=$BASE/ondemand.env
LIB=$BASE/ondemand.py
APP=evsiu-ondemand
EVSIU_ENV=$APPDATA/evsiu-cinema/app.env
# this NAS's LAN address (the other apps are reached on it): OD_LAN_HOST, else NAS_IP from evsiu-cinema's app.env
# (install.sh writes it; kept out of git), else the address of the default route's interface
LAN=${OD_LAN_HOST:-$(sed -n 's/^NAS_IP=//p' "$EVSIU_ENV" 2>/dev/null | tail -1 || true)}
[ -n "$LAN" ] || LAN=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
[ -n "$LAN" ] || { echo "set NAS_IP=<this NAS's LAN address> in $EVSIU_ENV (or OD_LAN_HOST)" >&2; exit 1; }
# image versions: the one list in deploy/.env.example (deploy/README.md "Service versions"), read from the checkout
# this script sits in; the values below are only the fallback when the script is piped in on its own (bash -s).
# AltMount: an ALTMOUNT_IMAGE already in this app's env file (evsiu's own build on Edison's NAS) is kept as is.
pin() { sed -n "s/^$1=\([^[:space:]#]*\).*/\1/p" "$(dirname "$0")/../.env.example" 2>/dev/null | head -1 | grep . || echo "$2"; }
ALTMOUNT_TAG=$(pin ALTMOUNT_TAG v0.3.2)
ALTMOUNT_CANDIDATES="$(pin ALTMOUNT_IMAGE ghcr.io/javi11/altmount) ghcr.io/kipsilabs/altmount ghcr.io/javi11/altmount docker.io/laris11/altmount"
# evsiu's own rclone (deploy/rclone) when this NAS may pull it, else the stock one (which hangs on a cut-off file)
RCLONE_IMAGE=$(pin EVSIU_RCLONE_IMAGE ghcr.io/evsiu/evsiu-cinema-rclone):$(pin EVSIU_RCLONE_TAG 1.76.1-evsiu.1)
RCLONE_STOCK=rclone/rclone:$(pin RCLONE_TAG 1.76.1)
FLARESOLVERR_IMAGE=ghcr.io/flaresolverr/flaresolverr:$(pin FLARESOLVERR_TAG v3.5.2)
MAINTAINERR_IMAGE=ghcr.io/maintainerr/maintainerr:$(pin MAINTAINERR_TAG 3.34.0)
CLEANUPARR_IMAGE=ghcr.io/cleanuparr/cleanuparr:$(pin CLEANUPARR_TAG 2.11.3)

REENTER_USENET=0; REENTER_QBIT=0; ARM=0
for a in "$@"; do
  case $a in
    --usenet) REENTER_USENET=1 ;;
    --qbit) REENTER_QBIT=1 ;;
    --arm) ARM=1 ;;
    *) echo "unknown option $a (use --usenet, --qbit, --arm)"; exit 64 ;;
  esac
done

say() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
note() { printf '  %s\n' "$*"; }
warn() { printf '  \033[1;33mWARN\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
# OD_AUTO_YES=regex answers matching yes/no questions with yes (unattended runs)
ask_yn() { local a; if [ -n "${OD_AUTO_YES:-}" ] && [[ $1 =~ $OD_AUTO_YES ]]; then note "$1 -> yes (auto)"; return 0; fi; read -rp "  $1 [y/N] " a || true; [[ $a =~ ^[Yy] ]]; }
getkey() { [ -f "$2" ] && sed -n "s/^$1=//p" "$2" | tail -1 || true; }
setkey() { # setkey FILE NAME VALUE — replace or append without echoing the value
  local f=$1 name=$2 val=$3 tmp
  tmp=$(mktemp); grep -v "^$name=" "$f" > "$tmp" 2>/dev/null || true
  printf '%s=%s\n' "$name" "$val" >> "$tmp"; cat "$tmp" > "$f"; rm -f "$tmp"
}
# tn_job METHOD  (JSON array of the call's arguments on stdin) runs a TrueNAS job through the API client. midclt takes the
# arguments on its command line, and a whole compose file there is killed (exit 137) by sudo's log_subcmds on this NAS.
TN_PY='import sys, json
from truenas_api_client import Client
a = json.load(sys.stdin)
with Client() as c:
    c.call(sys.argv[1], *a, job=True)'
tn_job() { python3 -c "$TN_PY" "$1"; }
gen() { python3 -c "import secrets,sys; print(secrets.token_hex(int(sys.argv[1])//2))" "$1"; }
in_use() { ss -Hltn "sport = :$1" | grep -q . ; }
# host port a running container of this app already publishes for container port $2 (keeps ports stable on re-runs)
cur_port() { docker inspect -f "{{range \$p, \$b := .HostConfig.PortBindings}}{{if eq \$p \"$2/tcp\"}}{{(index \$b 0).HostPort}}{{end}}{{end}}" "$1" 2>/dev/null || true; }
pick_port() { # pick_port CONTAINER CONTAINER_PORT CANDIDATES…
  local c=$1 cp=$2 cur p; shift 2
  cur=$(cur_port "$c" "$cp")
  [ -n "$cur" ] && { echo "$cur"; return; }
  for p in "$@"; do in_use "$p" || { echo "$p"; return; }; done
  return 1
}
# the container of a compose service (TrueNAS names them ix-<app>-<service>-1, plain installs use the service name)
cname() { docker ps --format '{{.Names}}' --filter "label=com.docker.compose.service=$1" | head -1; }
project_of() { docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$1" 2>/dev/null || true; }
media_dest() { docker inspect -f "{{range .Mounts}}{{if eq .Source \"$MEDIA\"}}{{.Destination}}{{end}}{{end}}" "$1" 2>/dev/null | head -1; }
# an app's config.xml: appdata/<app> (our custom apps) or, for a TrueNAS catalog app (Sportarr), its ix volume
app_xml() { local f; for f in "$APPDATA/$1/config.xml" "/mnt/.ix-apps/app_mounts/$1/storage_entry/config.xml" "/mnt/.ix-apps/app_mounts/$1/config/config.xml"; do [ -r "$f" ] && { echo "$f"; return; }; done; echo "$APPDATA/$1/config.xml"; }
xml_key() { sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' "$(app_xml "$1")" 2>/dev/null | head -1 || true; }
listable() { timeout 20 docker exec "$1" ls "$MOUNT" > /dev/null 2>&1; }

[ "$(id -u)" = 0 ] || die "run as root (sudo -i first)"
for c in docker midclt python3 ss findmnt; do command -v "$c" > /dev/null || die "$c not found (is this the TrueNAS shell?)"; done
mkdir -p "$BASE"/{altmount,maintainerr,cleanuparr,backups} "$MOUNT" "$CACHE/vfsMeta/usenet" "$IMPORT_HOST"
chown 568:568 "$BASE"/{altmount,maintainerr,cleanuparr} "$MOUNT" "$CACHE" "$MEDIA/.altmount" "$IMPORT_HOST" 2>/dev/null || true
touch "$ENVF"; chmod 600 "$ENVF"
STATE=$BASE/state.json
: > "$STATE"; echo '{}' > "$STATE"

# the configurator (Python 3 standard library) travels inside this script, like install.sh's compose file
cat > "$LIB" <<'PY_EOF'
# evsiu on-demand configurator (embedded in deploy/truenas/ondemand-install.sh, written to
# /mnt/apps/appdata/evsiu-ondemand/ondemand.py on every run). Python 3 standard library only.
#   python3 ondemand.py <step>      steps: nntp-check altmount prowlarr prowlarr-sync arr qbit cleanuparr
#                                   maintainerr maintainerr-arm patch-compose summary
# Inputs come from the environment (the installer exports them from ondemand.env and the apps' config files);
# results that the summary needs go to $OD_STATE (JSON). Secrets are never printed: every message names a
# setting, never its value.
import json, os, socket, ssl, sys, time, difflib, urllib.request, urllib.error, urllib.parse

E = os.environ.get
STATE = E('OD_STATE', '/tmp/ondemand-state.json')
MOUNT = E('OD_MOUNT', '/mnt/apps/appdata/evsiu-ondemand/mount')
LAN = E('OD_LAN_HOST', '127.0.0.1')   # the shell part always exports the real one
KEEP_TAGS = ['prewarm', 'evsiu-keep']
BLOCK_NAMES = ['*.exe', '*.scr', '*.lnk', '*.bat', '*.cmd', '*.com', '*.pif', '*.vbs', '*.vbe', '*.wsf', '*.hta',
               '*.msi', '*.ps1', '*.jar', '*.zipx']
CLEANUPARR_BLOCKLIST = 'https://raw.githubusercontent.com/Cleanuparr/Cleanuparr/v2.10.11/blacklist'
changed = []   # human-readable list of what this run changed


def say(msg):
    print('  ' + msg, flush=True)


def warn(msg):
    print('  \033[1;33mWARN\033[0m ' + msg, flush=True)


def fail(msg, code=1):
    print('  \033[1;31mFAIL\033[0m ' + msg, flush=True)
    sys.exit(code)


def did(what):
    changed.append(what)
    say('changed: ' + what)


def load_state():
    try:
        with open(STATE) as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(**kv):
    s = load_state()
    s.update(kv)
    tmp = STATE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(s, f, indent=2)
    os.replace(tmp, STATE)


class HttpErr(Exception):
    def __init__(self, status, body, url):
        super().__init__('HTTP %s from %s' % (status, url))
        self.status, self.body = status, body


class Client:
    """tiny JSON/form HTTP client; keeps cookies by name (JWT / SID) without a domain check (127.0.0.1 vs localhost)"""

    def __init__(self, base, headers=None, timeout=30):
        self.base = base.rstrip('/')
        self.headers = dict(headers or {})
        self.cookies = {}
        self.timeout = timeout

    def req(self, method, path, json_body=None, form=None, query=None, ok=(200, 201, 202, 204), raw=False):
        url = self.base + path
        if query:
            url += '?' + urllib.parse.urlencode(query)
        data = None
        h = dict(self.headers)
        if json_body is not None:
            data = json.dumps(json_body).encode()
            h['Content-Type'] = 'application/json'
        elif form is not None:
            data = urllib.parse.urlencode(form).encode()
            h['Content-Type'] = 'application/x-www-form-urlencoded'
        if self.cookies:
            h['Cookie'] = '; '.join('%s=%s' % kv for kv in self.cookies.items())
        r = urllib.request.Request(url, data=data, headers=h, method=method)
        try:
            with urllib.request.urlopen(r, timeout=self.timeout) as resp:
                status, text, hdrs = resp.status, resp.read().decode('utf-8', 'replace'), resp.headers
        except urllib.error.HTTPError as e:
            status, text, hdrs = e.code, e.read().decode('utf-8', 'replace'), e.headers
        for c in hdrs.get_all('Set-Cookie') or []:
            kv = c.split(';', 1)[0]
            if '=' in kv:
                k, v = kv.split('=', 1)
                self.cookies[k.strip()] = v.strip()
        body = text
        if not raw and text:
            try:
                body = json.loads(text)
            except ValueError:
                body = text
        if status not in ok:
            raise HttpErr(status, body, self.base + path)
        return body

    def get(self, path, **kw):
        return self.req('GET', path, **kw)

    def post(self, path, **kw):
        return self.req('POST', path, **kw)

    def put(self, path, **kw):
        return self.req('PUT', path, **kw)

    def patch(self, path, **kw):
        return self.req('PATCH', path, **kw)


def short(body):
    s = json.dumps(body) if not isinstance(body, str) else body
    return s[:300]


def wait_for(fn, what, tries=40, delay=3):
    last = None
    for _ in range(tries):
        try:
            return fn()
        except Exception as e:  # noqa: BLE001 (any failure = not up yet)
            last = e
            time.sleep(delay)
    fail('%s did not answer: %s' % (what, last))


# ------------------------------------------------------------------ NNTP login check (before anything is saved)
def nntp_line(f):
    line = f.readline(4096).decode('utf-8', 'replace').strip()
    return (int(line[:3]) if line[:3].isdigit() else 0), line


def step_nntp_check():
    host, port = E('USENET_HOST', ''), int(E('USENET_PORT', '563'))
    use_tls = E('USENET_SSL', 'true') != 'false'
    user, pw = E('USENET_USER', ''), E('USENET_PASS', '')
    if not host or not user or not pw:
        fail('host, username and password are all required')
    try:
        raw = socket.create_connection((host, port), timeout=15)
    except OSError as e:
        fail('cannot reach %s:%d (%s) - check the host name and port' % (host, port, e.strerror or e))
    try:
        if use_tls:
            ctx = ssl.create_default_context()
            sock = ctx.wrap_socket(raw, server_hostname=host)
        else:
            sock = raw
        sock.settimeout(20)
        f = sock.makefile('rwb')
        code, line = nntp_line(f)
        if code not in (200, 201):
            fail('the server did not greet as an NNTP server (%s)' % line[:60])
        f.write(b'AUTHINFO USER ' + user.encode() + b'\r\n')
        f.flush()
        code, line = nntp_line(f)
        if code == 381:
            f.write(b'AUTHINFO PASS ' + pw.encode() + b'\r\n')
            f.flush()
            code, line = nntp_line(f)
        if code != 281:
            # 481/482/502 = credentials refused; the line never contains the password
            fail('login refused by %s (NNTP %d) - check the username/password' % (host, code), 2)
        try:
            f.write(b'QUIT\r\n')
            f.flush()
        except OSError:
            pass
        say('NNTP login OK: %s:%d %s' % (host, port, 'TLS' if use_tls else 'plain'))
    except ssl.SSLError as e:
        fail('TLS handshake with %s:%d failed (%s) - is this the SSL port (usually 563)?' % (host, port, e.reason))
    except OSError as e:
        fail('connection to %s:%d broke (%s)' % (host, port, e))
    finally:
        raw.close()


# ------------------------------------------------------------------ AltMount (published OpenAPI v0.3.2 + /live, /sabnzbd)
def altmount_sections():
    imp = E('OD_IMPORT_DIR', '/media/.altmount/completed')
    arr = lambda kind, port, key, cat: [{'name': kind, 'url': 'http://%s:%s' % (LAN, port), 'api_key': key, 'category': cat, 'enabled': True}] if key else []
    cats = [{'name': 'Default', 'order': 0, 'priority': 0, 'dir': 'complete', 'type': ''},
            {'name': 'movies', 'order': 1, 'priority': 0, 'dir': 'movies', 'type': 'radarr'},
            {'name': 'tv', 'order': 2, 'priority': 0, 'dir': 'tv', 'type': 'sonarr'}]
    return {
        'sabnzbd': {'sabnzbd': {'enabled': True, 'complete_dir': '/', 'categories': cats}},
        'import': {'import': {'import_strategy': 'SYMLINK', 'import_dir': imp}},
        'mount_path': {'mount_path': MOUNT, 'mount_type': 'none'},
        'health': {'health': {'enabled': True, 'library_dir': E('OD_LIBRARY_DIR', '/media')}},
        'webdav': {'webdav': {'user': E('ALTMOUNT_WEBDAV_USER', 'rclone')}},
        'auth': {'auth': {'login_required': True}},
        'arrs': {'arrs': {'enabled': True, 'queue_cleanup_enabled': True,
                          'radarr_instances': arr('radarr', E('OD_RADARR_PORT', '7878'), E('RADARR_API_KEY', ''), 'movies'),
                          'sonarr_instances': arr('sonarr', E('OD_SONARR_PORT', '8989'), E('SONARR_API_KEY', ''), 'tv')}},
    }


# AltMount v0.3.2 panics at startup ("[CORS] 'AllowCredentials' is true, but 'AllowOrigins' cannot be '*'") unless
# api.allowed_origins lists real origins
AM_ORIGINS = ['http://%s:%s' % (LAN, E('OD_ALTMOUNT_PORT', '3002')), 'http://localhost:%s' % E('OD_ALTMOUNT_PORT', '3002'), 'http://127.0.0.1:%s' % E('OD_ALTMOUNT_PORT', '3002')]


def altmount_first_config():
    """config.yaml for the first start (JSON is valid YAML 1.2); written by the installer only when it does not exist"""
    s = altmount_sections()
    cfg = {
        'webdav': {'port': 8080, 'user': E('ALTMOUNT_WEBDAV_USER', 'rclone'), 'password': E('ALTMOUNT_WEBDAV_PASSWORD')},
        'api': {'prefix': '/api', 'key_override': E('ALTMOUNT_API_KEY'), 'allowed_origins': AM_ORIGINS},
        'auth': {'login_required': True},
        'database': {'path': '/config/altmount.db'},
        'metadata': {'root_path': '/config/metadata'},
        'log': {'level': 'info'},
        'mount_type': 'none',
        'mount_path': MOUNT,
        'import': dict(s['import']['import'], max_processor_workers=2),
        'health': s['health']['health'],
        'sabnzbd': s['sabnzbd']['sabnzbd'],
        'arrs': s['arrs']['arrs'],
        'providers': [provider_body(with_password=True)],
    }
    path = sys.argv[2]
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(cfg, f, indent=2)
    say('wrote the first-run AltMount config (%s)' % path)


def provider_body(with_password):
    b = {'host': E('USENET_HOST'), 'port': int(E('USENET_PORT', '563')), 'username': E('USENET_USER'),
         'max_connections': int(E('USENET_CONNECTIONS', '20')), 'tls': E('USENET_SSL', 'true') != 'false', 'enabled': True}
    if with_password:
        b['password'] = E('USENET_PASS')
    return b


def subset_diff(cur, want, path=''):
    out = []
    if isinstance(want, dict):
        cur = cur if isinstance(cur, dict) else {}
        for k, v in want.items():
            out += subset_diff(cur.get(k), v, (path + '.' if path else '') + k)
        return out
    if cur != want:
        out.append(path)
    return out


def altmount_client():
    c = Client(E('OD_ALTMOUNT_URL', 'http://127.0.0.1:3000'))
    wait_for(lambda: c.get('/live', raw=True), 'AltMount /live')
    user, pw = E('ALTMOUNT_ADMIN_USER', 'evsiu'), E('ALTMOUNT_ADMIN_PASSWORD', '')
    reg = c.get('/api/auth/registration-status').get('data') or {}
    if reg.get('registration_enabled'):
        c.post('/api/auth/register', json_body={'username': user, 'password': pw})
        did('AltMount admin account "%s" created (password in ondemand.env)' % user)
    try:
        c.post('/api/auth/login', json_body={'username': user, 'password': pw})
    except HttpErr as e:
        if e.status == 401:
            fail('AltMount refused ALTMOUNT_ADMIN_USER/PASSWORD from ondemand.env (reset it in the AltMount UI, then re-run)')
        raise
    return c


def step_altmount():
    c = altmount_client()
    cfg = c.get('/api/config').get('data') or {}
    for section, body in altmount_sections().items():
        want, cur = json.loads(json.dumps(body)), json.loads(json.dumps(cfg))
        if section == 'sabnzbd':
            proj = lambda cs: [{'name': x.get('name'), 'dir': x.get('dir'), 'type': x.get('type') or ''} for x in cs or []]
            want['sabnzbd']['categories'] = proj(want['sabnzbd']['categories'])
            cur.setdefault('sabnzbd', {})['categories'] = proj((cur.get('sabnzbd') or {}).get('categories'))
        if section == 'arrs':
            keyed = lambda l: sorted('%s|%s|%s' % (i.get('name'), i.get('url'), 'key' if (i.get('api_key') or i.get('api_key_set')) else '-') for i in l or [])
            for k in ('radarr_instances', 'sonarr_instances'):
                want['arrs'][k] = keyed(want['arrs'][k])
                cur.setdefault('arrs', {})[k] = keyed((cur.get('arrs') or {}).get(k))
        d = subset_diff(cur, want)
        if d:
            c.patch('/api/config/' + section, json_body=body)
            did('AltMount config %s (%s)' % (section, ', '.join(d)))
    key = E('ALTMOUNT_API_KEY', '')
    if len(key) != 32:
        fail('ALTMOUNT_API_KEY must be exactly 32 characters (AltMount ignores any other length)')
    cur_key = ((cfg.get('api') or {}).get('key_override')) or ''
    if not cur_key or (cur_key != key and not set(cur_key) <= {'*'}):
        c.patch('/api/config/api', json_body={'api': {'prefix': '/api', 'key_override': key, 'allowed_origins': AM_ORIGINS}})
        did('AltMount SABnzbd API key (api.key_override)')
    want = provider_body(False)
    provs = cfg.get('providers') or []
    ex = next((p for p in provs if p.get('host') == want['host']), None)
    rotate = E('OD_PROVIDER_CHANGED', '') == '1'
    if not ex:
        c.post('/api/providers', json_body=provider_body(True))
        did('AltMount provider %s:%d (%d connections)' % (want['host'], want['port'], want['max_connections']))
    else:
        d = subset_diff(ex, want)
        if d or rotate or ex.get('password_set') is False:
            c.put('/api/providers/%s' % ex['id'], json_body=provider_body(True))
            did('AltMount provider %s (%s)' % (want['host'], ', '.join(d) or 'password'))
    # verify: provider login through AltMount itself, SABnzbd API with the key the *arrs use, system health
    t = c.post('/api/providers/test', json_body={'host': want['host'], 'port': want['port'], 'username': want['username'], 'password': E('USENET_PASS'), 'tls': want['tls']}).get('data') or {}
    nntp_ok = bool(t.get('success'))
    say('AltMount -> provider login: %s%s' % ('OK' if nntp_ok else 'FAILED', (' (%s ms)' % t.get('rtt_ms')) if nntp_ok else ' (%s)' % str(t.get('error_message', ''))[:120]))
    sab = Client(c.base).get('/sabnzbd/api', query={'mode': 'version', 'output': 'json', 'apikey': key})
    sab_ok = isinstance(sab, dict) and sab.get('version') and sab.get('status') is not False
    say('AltMount SABnzbd API: %s' % ('OK (version %s)' % sab.get('version') if sab_ok else 'NOT answering with the key - check sabnzbd.enabled'))
    health = 'unknown'
    try:
        health = (c.get('/api/system/health').get('data') or {}).get('status', 'unknown')
    except HttpErr as e:
        health = 'HTTP %s' % e.status
    say('AltMount system health: %s' % health)
    save_state(altmount={'nntp_ok': nntp_ok, 'sabnzbd_ok': bool(sab_ok), 'health': health})
    if not nntp_ok or not sab_ok:
        sys.exit(1)


# ------------------------------------------------------------------ Radarr / Sonarr (published OpenAPI v3)
def arr_client(kind):
    port = E('OD_%s_PORT' % kind.upper(), '7878' if kind == 'radarr' else '8989')
    url = E('OD_%s_URL' % kind.upper(), 'http://127.0.0.1:%s' % port)
    key = E('%s_API_KEY' % kind.upper(), '')
    if not key:
        fail('%s: no API key (config.xml not found)' % kind)
    return Client(url, {'X-Api-Key': key})


def set_fields(fields, values):
    out = []
    for f in fields:
        f = dict(f)
        if f.get('name') in values:
            f['value'] = values[f['name']]
        out.append(f)
    return out


def field_diff(fields, values):
    cur = {f.get('name'): f.get('value') for f in fields or []}
    d = []
    for k, v in values.items():
        c = cur.get(k)
        if isinstance(c, str) and set(c) == {'*'} and c:
            continue   # masked secret: assume it is right (never re-sent unless the name/host changed)
        if c != v:
            d.append('fields.' + k)
    return d


def test_client(c, kind, resource):
    try:
        c.post('/api/v3/downloadclient/test', json_body=resource)
        return True, ''
    except HttpErr as e:
        msgs = [x.get('errorMessage', '') for x in e.body] if isinstance(e.body, list) else [short(e.body)]
        return False, '; '.join(m for m in msgs if m)[:240]


def step_arr():
    kind = sys.argv[2]
    radarr = kind == 'radarr'
    c = arr_client(kind)
    st = c.get('/api/v3/system/status')
    say('%s %s' % (kind, st.get('version')))
    # tags the app and Maintainerr use
    tags = c.get('/api/v3/tag')
    for label in KEEP_TAGS:
        if not any(t.get('label') == label for t in tags):
            c.post('/api/v3/tag', json_body={'label': label})
            did('%s tag "%s"' % (kind, label))
    # download clients: AltMount (SABnzbd API) priority 1, every qBittorrent priority 2
    clients = c.get('/api/v3/downloadclient')
    cat_field = 'movieCategory' if radarr else 'tvCategory'
    am_fields = {'host': LAN, 'port': int(E('OD_ALTMOUNT_PORT', '3000')), 'useSsl': False, 'urlBase': '/sabnzbd',
                 'apiKey': E('ALTMOUNT_API_KEY'), cat_field: 'movies' if radarr else 'tv'}
    top = {'enable': True, 'priority': 1, 'removeCompletedDownloads': True, 'removeFailedDownloads': True}
    am = next((x for x in clients if x.get('name') == 'AltMount'), None)
    if not am:
        tpl = next((s for s in c.get('/api/v3/downloadclient/schema') if s.get('implementation') == 'Sabnzbd'), None)
        if not tpl:
            fail('%s offers no SABnzbd download client type' % kind)
        body = dict(tpl, **top)
        body.update(name='AltMount', tags=[], fields=set_fields(tpl.get('fields', []), am_fields))
        body.pop('id', None)
        body.pop('presets', None)
        am = c.post('/api/v3/downloadclient', json_body=body, query={'forceSave': 'true'})
        did('%s download client AltMount (SABnzbd, priority 1)' % kind)
    else:
        d = subset_diff(am, top) + field_diff(am.get('fields'), am_fields)
        if d:
            am = c.put('/api/v3/downloadclient/%s' % am['id'], json_body=dict(am, **top, fields=set_fields(am.get('fields', []), am_fields)), query={'forceSave': 'true'})
            did('%s download client AltMount (%s)' % (kind, ', '.join(d)))
    qbs = [x for x in c.get('/api/v3/downloadclient') if x.get('implementation') == 'QBittorrent']
    for q in qbs:
        want = {'priority': 2, 'removeCompletedDownloads': True}
        d = subset_diff(q, want)
        if d:
            c.put('/api/v3/downloadclient/%s' % q['id'], json_body=dict(q, **want), query={'forceSave': 'true'})
            did('%s download client "%s" (%s)' % (kind, q.get('name'), ', '.join(d)))
    if not qbs:
        warn('%s has no qBittorrent client: torrents cannot be the fallback' % kind)
    # remote path mapping: only when this *arr sees tank/media somewhere other than /media (AltMount reports /media/...)
    dest = E('OD_%s_MEDIA_DEST' % kind.upper(), '/media').rstrip('/')
    imp = E('OD_IMPORT_DIR', '/media/.altmount/completed').rstrip('/') + '/'
    if dest != '/media':
        local = dest + imp[len('/media'):]
        maps = c.get('/api/v3/remotepathmapping')
        if not any(m.get('host') == LAN and m.get('remotePath') == imp for m in maps):
            c.post('/api/v3/remotepathmapping', json_body={'host': LAN, 'remotePath': imp, 'localPath': local})
            did('%s remote path mapping %s -> %s' % (kind, imp, local))
    # completed download handling on; Move/hardlink keep the symlink a symlink (same dataset)
    dcc = c.get('/api/v3/config/downloadclient')
    if dcc.get('enableCompletedDownloadHandling') is not True:
        c.put('/api/v3/config/downloadclient/%s' % dcc['id'], json_body=dict(dcc, enableCompletedDownloadHandling=True))
        did('%s completed download handling on' % kind)
    mm = c.get('/api/v3/config/mediamanagement')
    if mm.get('copyUsingHardlinks') is not True:
        c.put('/api/v3/config/mediamanagement/%s' % mm['id'], json_body=dict(mm, copyUsingHardlinks=True))
        did('%s "use hardlinks instead of copy" on' % kind)
    # indexers by protocol; the Usenet-first delay only bites when a Usenet indexer exists
    idx = c.get('/api/v3/indexer')
    usenet = sum(1 for i in idx if i.get('protocol') == 'usenet')
    torrent = sum(1 for i in idx if i.get('protocol') == 'torrent')
    delays = c.get('/api/v3/delayprofile')
    dp = next((d for d in delays if not d.get('tags')), delays[0] if delays else None)
    want = {'enableUsenet': True, 'enableTorrent': True, 'preferredProtocol': 'usenet', 'usenetDelay': 0,
            'torrentDelay': int(E('OD_TORRENT_DELAY_MIN', '10')) if usenet else 0, 'bypassIfHighestQuality': True}
    if dp:
        d = subset_diff(dp, want)
        if d:
            c.put('/api/v3/delayprofile/%s' % dp['id'], json_body=dict(dp, **want))
            did('%s delay profile (%s)' % (kind, ', '.join(d)))
    delay_active = bool(dp) and usenet > 0
    # test the clients the way the UI's Test button does
    res = {}
    for x in c.get('/api/v3/downloadclient'):
        if x.get('name') == 'AltMount' or x.get('implementation') == 'QBittorrent':
            ok, msg = test_client(c, kind, x)
            res[x.get('name')] = ok
            say('%s test "%s": %s' % (kind, x.get('name'), 'OK' if ok else 'FAILED ' + msg))
    q = c.get('/api/v3/queue', query={'pageSize': 100})
    stuck = [r.get('title') for r in (q.get('records') or []) if r.get('trackedDownloadState') in ('importPending', 'importBlocked', 'failedPending')]
    for h in c.get('/api/v3/health'):
        if h.get('source') in ('DownloadClientCheck', 'RemotePathMappingCheck', 'ImportMechanismCheck', 'DownloadClientStatusCheck', 'DownloadClientRootFolderCheck'):
            warn('%s health: %s' % (kind, h.get('message')))
    save_state(**{kind: {'clients_ok': res, 'usenet_indexers': usenet, 'torrent_indexers': torrent, 'delay_active': delay_active, 'stuck': stuck[:10]}})
    if not res.get('AltMount'):
        sys.exit(1)


# ------------------------------------------------------------------ Prowlarr (published OpenAPI v1)
def prowlarr():
    key = E('PROWLARR_API_KEY', '')
    if not key:
        fail('Prowlarr: no API key (config.xml not found)')
    return Client(E('OD_PROWLARR_URL', 'http://127.0.0.1:9696'), {'X-Api-Key': key})


def step_prowlarr():
    c = prowlarr()
    fs_url = 'http://%s:%s/' % (LAN, E('OD_FS_PORT', '8191'))
    proxies = [p for p in c.get('/api/v1/indexerproxy') if p.get('implementation') == 'FlareSolverr']
    if not proxies:
        tpl = next((s for s in c.get('/api/v1/indexerproxy/schema') if s.get('implementation') == 'FlareSolverr'), None)
        tags = c.get('/api/v1/tag')
        tag = next((t for t in tags if t.get('label') == 'flaresolverr'), None) or c.post('/api/v1/tag', json_body={'label': 'flaresolverr'})
        body = dict(tpl, name='FlareSolverr', tags=[tag['id']], fields=set_fields(tpl.get('fields', []), {'host': fs_url}))
        body.pop('id', None)
        body.pop('presets', None)
        proxies = [c.post('/api/v1/indexerproxy', json_body=body)]
        did('Prowlarr indexer proxy FlareSolverr -> %s (tag "flaresolverr": add it to 1337x/EZTV)' % fs_url)
    fs_ok = False
    for p in proxies:
        if field_diff(p.get('fields'), {'host': fs_url}):
            p = c.put('/api/v1/indexerproxy/%s' % p['id'], json_body=dict(p, fields=set_fields(p.get('fields', []), {'host': fs_url})))
            did('Prowlarr proxy "%s" host -> %s' % (p.get('name'), fs_url))
        try:
            c.post('/api/v1/indexerproxy/test', json_body=p)
            fs_ok = True
            say('Prowlarr proxy "%s" test: OK' % p.get('name'))
        except HttpErr as e:
            warn('Prowlarr proxy "%s" test failed: %s' % (p.get('name'), short(e.body)))
    proxy_tags = {t for p in proxies for t in p.get('tags') or []}
    idx = c.get('/api/v1/indexer')
    reenabled = []
    for i in idx:
        cf = any(n in (i.get('name') or '').lower() for n in ('1337x', 'eztv')) or (proxy_tags & set(i.get('tags') or []))
        if fs_ok and cf and not i.get('enable'):
            try:
                c.post('/api/v1/indexer/test', json_body=dict(i, enable=True))
                c.put('/api/v1/indexer/%s' % i['id'], json_body=dict(i, enable=True))
                reenabled.append(i.get('name'))
                did('Prowlarr indexer "%s" enabled again (test OK through FlareSolverr)' % i.get('name'))
            except HttpErr as e:
                warn('Prowlarr indexer "%s" still fails its test: %s' % (i.get('name'), short(e.body)))
    idx = c.get('/api/v1/indexer')
    usenet = [i.get('name') for i in idx if i.get('protocol') == 'usenet']
    torrent = [i.get('name') for i in idx if i.get('protocol') == 'torrent']
    say('Prowlarr indexers: %d torrent, %d Usenet%s' % (len(torrent), len(usenet), (' (' + ', '.join(usenet) + ')') if usenet else ''))
    for h in c.get('/api/v1/health'):
        say('Prowlarr health: %s' % h.get('message'))
    save_state(prowlarr={'flaresolverr_ok': fs_ok, 'reenabled': reenabled, 'usenet': len(usenet), 'torrent': len(torrent)})
    sys.exit(0 if usenet else 3)


def step_prowlarr_sync():
    c = prowlarr()
    cmd = c.post('/api/v1/command', json_body={'name': 'ApplicationIndexerSync'})
    status = cmd.get('status')
    for _ in range(40):
        if status in ('completed', 'failed', 'aborted', 'cancelled', 'orphaned'):
            break
        time.sleep(2)
        status = c.get('/api/v1/command/%s' % cmd['id']).get('status')
    say('Prowlarr "Sync App Indexers": %s' % status)
    got = {}
    for kind in ('radarr', 'sonarr'):
        idx = arr_client(kind).get('/api/v3/indexer')
        got[kind] = sum(1 for i in idx if i.get('protocol') == 'usenet')
        say('%s now has %d Usenet indexer(s)' % (kind, got[kind]))
    save_state(sync={'status': status, **got})
    sys.exit(0 if all(got.values()) else 1)


# ------------------------------------------------------------------ qBittorrent (WebUI API v2, behind gluetun)
def step_qbit():
    c = Client(E('OD_QBIT_URL', 'http://127.0.0.1:8095'))
    user, pw = E('QBIT_USER', ''), E('QBIT_PASSWORD', '')
    if user and pw:
        r = c.post('/api/v2/auth/login', form={'username': user, 'password': pw}, raw=True)
        if not str(r).startswith('Ok'):
            fail('qBittorrent refused the login (username/password)', 2)
    try:
        prefs = c.get('/api/v2/app/preferences')
    except HttpErr as e:
        if e.status in (401, 403):
            fail('qBittorrent wants a login', 2)
        raise
    names = [n for n in (prefs.get('excluded_file_names') or '').split('\n') if n.strip()]
    merged = names + [n for n in BLOCK_NAMES if n not in names]
    want = {'excluded_file_names_enabled': True, 'excluded_file_names': '\n'.join(merged),
            'max_ratio_enabled': True, 'max_ratio': 1.0, 'max_seeding_time_enabled': True, 'max_seeding_time': 1440,
            'max_ratio_act': 0}   # 0 = Stop: Sonarr/Radarr then remove the torrent + files (after import), see README
    if E('OD_QBIT_WHITELIST', '') == '1':
        cur = [s for s in (prefs.get('bypass_auth_subnet_whitelist') or '').replace(',', '\n').split('\n') if s.strip()]
        want['bypass_auth_subnet_whitelist_enabled'] = True
        want['bypass_auth_subnet_whitelist'] = '\n'.join(cur + [s for s in ('172.16.0.0/12',) if s not in cur])
    d = [k for k, v in want.items() if prefs.get(k) != v]
    if d:
        c.post('/api/v2/app/setPreferences', form={'json': json.dumps({k: want[k] for k in d})})
        did('qBittorrent preferences (%s)' % ', '.join(d))
    say('qBittorrent: blocked names %s; seeding stops at ratio 1.0 or 1 day, then Sonarr/Radarr remove it' % ' '.join(BLOCK_NAMES[:5]) + ' ...')
    save_state(qbit={'ok': True})


# ------------------------------------------------------------------ Cleanuparr 2.10.11 (no published spec; source-derived)
def step_cleanuparr():
    c = Client(E('OD_CLEANUPARR_URL', 'http://127.0.0.1:11011'))
    wait_for(lambda: c.get('/api/auth/status'), 'Cleanuparr')
    user, pw = E('CLEANUPARR_USER', 'evsiu'), E('CLEANUPARR_PASSWORD', '')
    if not c.get('/api/auth/status').get('setupCompleted'):
        c.post('/api/auth/setup/account', json_body={'username': user, 'password': pw}, ok=(200, 201, 409))
        c.post('/api/auth/setup/complete', ok=(200, 201, 204, 409))
        did('Cleanuparr admin account "%s" (password in ondemand.env)' % user)
    r = c.post('/api/auth/login', json_body={'username': user, 'password': pw})
    if r.get('requiresTwoFactor') or not r.get('tokens'):
        fail('Cleanuparr login needs 2FA: turn it off for the install, or set it up by hand')
    c.headers['Authorization'] = 'Bearer ' + r['tokens']['accessToken']
    for kind, ver in (('radarr', 6), ('sonarr', 4)):
        key = E('%s_API_KEY' % kind.upper(), '')
        if not key:
            continue
        want = {'enabled': True, 'name': kind, 'url': 'http://%s:%s' % (LAN, E('OD_%s_PORT' % kind.upper(), '7878' if kind == 'radarr' else '8989')), 'apiKey': key, 'version': ver}
        cur = next((x for x in c.get('/api/configuration/%s' % kind).get('instances') or [] if x.get('name') == kind), None)
        if not cur:
            c.post('/api/configuration/%s/instances' % kind, json_body=want)
            did('Cleanuparr %s instance' % kind)
        elif [k for k in subset_diff(cur, {k: v for k, v in want.items() if k != 'apiKey'})]:
            c.put('/api/configuration/%s/instances/%s' % (kind, cur['id']), json_body=want)
            did('Cleanuparr %s instance (updated)' % kind)
    qb_host = 'http://%s:%s' % (LAN, E('OD_QBIT_PORT', '8095'))
    want_qb = {'enabled': True, 'name': 'qBittorrent', 'typeName': 'qBittorrent', 'host': qb_host, 'username': E('QBIT_USER', ''), 'password': E('QBIT_PASSWORD', ''), 'urlBase': ''}
    clients = c.get('/api/configuration/download_client').get('clients') or []
    cur = next((x for x in clients if x.get('name') == 'qBittorrent'), None)
    if not cur:
        c.post('/api/configuration/download_client', json_body=want_qb)
        did('Cleanuparr download client qBittorrent (%s)' % qb_host)
    elif str(cur.get('host', '')).rstrip('/') != qb_host or cur.get('username') != want_qb['username'] or E('OD_QBIT_CHANGED') == '1':
        c.put('/api/configuration/download_client/%s' % cur['id'], json_body=want_qb)
        did('Cleanuparr download client qBittorrent (updated)')
    # queue cleaner: strike failed imports (all reasons: Exclude mode, no patterns), errored and metadata-stuck torrents;
    # removal goes through the *arr with blocklist = a new search starts
    qc = c.get('/api/configuration/queue_cleaner')
    want = {'enabled': True, 'cronExpression': '0 0/5 * * * ?',
            'failedImport': {'maxStrikes': 3, 'ignorePrivate': True, 'deletePrivate': False, 'skipIfNotFoundInClient': True, 'patterns': [], 'patternMode': 'Exclude'},
            'errored': {'maxStrikes': 3, 'ignorePrivate': True, 'deletePrivate': False},
            'downloadingMetadataMaxStrikes': 3}
    d = subset_diff(qc, want)
    if d:
        body = {k: qc.get(k) for k in ('enabled', 'cronExpression', 'useAdvancedScheduling', 'failedImport', 'downloadingMetadataMaxStrikes', 'errored', 'processNoContentId', 'ignoredDownloads') if k in qc}
        body.update(want)
        body['failedImport'] = dict(qc.get('failedImport') or {}, **want['failedImport'])
        body['errored'] = dict(qc.get('errored') or {}, **want['errored'])
        c.put('/api/configuration/queue_cleaner', json_body=body)
        did('Cleanuparr queue cleaner (%s)' % ', '.join(d))
    # stalled and slow torrents: strike 5 times (5 x 5 min), then remove + blocklist + search again
    rules = {'stall': {'name': 'evsiu stalled', 'enabled': True, 'maxStrikes': 5, 'privacyType': 'Public', 'minCompletionPercentage': 0, 'maxCompletionPercentage': 100, 'resetStrikesOnProgress': True, 'deletePrivateTorrentsFromClient': False, 'changeCategory': False},
             'slow': {'name': 'evsiu slow', 'enabled': True, 'maxStrikes': 5, 'privacyType': 'Public', 'minCompletionPercentage': 0, 'maxCompletionPercentage': 100, 'resetStrikesOnProgress': True, 'deletePrivateTorrentsFromClient': False, 'changeCategory': False, 'minSpeed': '100KB', 'maxTimeHours': 0, 'ignoreWhileAltSpeedActive': True}}
    for kind, rule in rules.items():
        have = c.get('/api/queue-rules/%s' % kind)
        cur = next((x for x in have if (x.get('name') or '').lower() == rule['name']), None)
        try:
            if not cur:
                c.post('/api/queue-rules/%s' % kind, json_body=rule)
                did('Cleanuparr %s rule "%s"' % (kind, rule['name']))
            elif subset_diff(cur, rule):
                c.put('/api/queue-rules/%s/%s' % (kind, cur['id']), json_body=rule)
                did('Cleanuparr %s rule "%s" (updated)' % (kind, rule['name']))
        except HttpErr as e:
            warn('Cleanuparr kept your own %s rules (%s): %s' % (kind, len(have), short(e.body)))
    # malware blocker: Cleanuparr's maintained blacklist (*.exe, *.scr, *.lnk, *.bat, *.zipx ... 850 patterns, pinned
    # to the v2.10.11 tag); a torrent with any blocked file is removed and blocklisted in the *arr
    mb = c.get('/api/configuration/malware_blocker')
    bl = {'enabled': True, 'blocklistType': 'Blacklist', 'blocklistPath': CLEANUPARR_BLOCKLIST}
    want = {'enabled': True, 'ignorePrivate': True, 'deletePrivate': False, 'deleteIfAnyFileBlocked': True, 'sonarr': bl, 'radarr': bl}
    d = subset_diff(mb, want)
    if d:
        body = {k: mb.get(k) for k in ('enabled', 'cronExpression', 'useAdvancedScheduling', 'ignorePrivate', 'deletePrivate', 'processNoContentId', 'deleteIfAnyFileBlocked', 'sonarr', 'radarr', 'lidarr', 'readarr', 'whisparr', 'sportarr', 'lazyLibrarian', 'ignoredDownloads') if k in mb}
        body.update(want)
        c.put('/api/configuration/malware_blocker', json_body=body)
        did('Cleanuparr malware blocker (%s)' % ', '.join(d))
    say('Cleanuparr: failed imports struck x3, stalled/slow torrents x5, malware blocklist on for Sonarr + Radarr')
    save_state(cleanuparr={'ok': True})


# ------------------------------------------------------------------ Maintainerr 3.30.1 (source-derived)
APP = {'RADARR': 1, 'SONARR': 2, 'JELLYFIN': 6}
ACT = {'EQUALS': 2, 'CONTAINS': 4, 'BEFORE': 5, 'NOT_CONTAINS': 9}
PROP = {'TAGS': 2, 'JF_ADD_DATE': 0, 'JF_VIEW_COUNT': 5, 'JF_LAST_VIEWED': 7}
DO_NOTHING, DELETE = 4, 0
DAY = 86400


def rule(section, op, app, prop, act, rtype, value):
    return {'operator': op, 'action': act, 'firstVal': [app, prop], 'customVal': {'ruleTypeId': rtype, 'value': value}, 'section': section}


def prewarm_rules(arr, days):
    return [rule(0, None, arr, PROP['TAGS'], ACT['CONTAINS'], 2, 'prewarm'),
            rule(0, 0, APP['JELLYFIN'], PROP['JF_VIEW_COUNT'], ACT['EQUALS'], 0, '0'),
            rule(0, 0, APP['JELLYFIN'], PROP['JF_ADD_DATE'], ACT['BEFORE'], 0, str(days * DAY))]


def ondemand_rules(arr, days):
    nk = lambda s, op: rule(s, op, arr, PROP['TAGS'], ACT['NOT_CONTAINS'], 2, 'evsiu-keep')
    added = lambda s: rule(s, 0, APP['JELLYFIN'], PROP['JF_ADD_DATE'], ACT['BEFORE'], 0, str(days * DAY))
    return [nk(0, None), added(0), rule(0, 0, APP['JELLYFIN'], PROP['JF_LAST_VIEWED'], ACT['BEFORE'], 0, str(days * DAY)),
            nk(1, 1), added(1), rule(1, 0, APP['JELLYFIN'], PROP['JF_VIEW_COUNT'], ACT['EQUALS'], 0, '0')]


def norm_rule(r):
    return {'operator': r.get('operator'), 'action': r.get('action'), 'firstVal': r.get('firstVal'), 'lastVal': r.get('lastVal'), 'customVal': r.get('customVal'), 'section': r.get('section', 0)}


def jellyfin():
    key = E('JELLYFIN_API_KEY', '')
    if not key:
        fail('no Jellyfin API key (evsiu-cinema app.env JELLYFIN_API_KEY): run the evsiu-cinema installer first')
    return Client(E('OD_JELLYFIN_URL', 'http://127.0.0.1:8096'), {'Authorization': 'MediaBrowser Client="evsiu-ondemand", Device="truenas", DeviceId="evsiu-ondemand", Version="1", Token="%s"' % key}), key


def maintainerr_groups(c, jf_libs, ids, arm):
    days = int(E('OD_DELETE_AFTER_DAYS', '30'))
    pre_days = int(E('OD_PREWARM_DAYS', '3'))
    groups = c.get('/api/rules') or []
    out = []
    for lib in jf_libs:
        movie = lib['type'] == 'movies'
        arr = APP['RADARR'] if movie else APP['SONARR']
        sid = ids.get('radarr' if movie else 'sonarr')
        if not sid:
            warn('Maintainerr: no %s server, rules for "%s" skipped' % ('Radarr' if movie else 'Sonarr', lib['name']))
            continue
        for name, desc, rules in (
                ('evsiu · %s · unwatched pre-warms' % lib['name'], 'Pre-warmed by evsiu Media, never played, added more than %d days ago' % pre_days, prewarm_rules(arr, pre_days)),
                ('evsiu · %s · on demand' % lib['name'], 'Not kept for anyone (tag evsiu-keep) and idle for %d days' % days, ondemand_rules(arr, days))):
            ex = next((g for g in groups if g.get('name') == name), None)
            armed = arm or (ex is not None and ex.get('arrAction') == DELETE)
            body = {'name': name, 'description': desc, 'libraryId': lib['id'], 'isActive': True,
                    'arrAction': DELETE if armed else DO_NOTHING, 'useRules': True, 'dataType': 'movie' if movie else 'show',
                    'listExclusions': False, 'forceSeerr': True, 'cleanupLeftoverFolders': True,
                    ('radarrSettingsId' if movie else 'sonarrSettingsId'): sid,
                    'collection': {'visibleOnHome': False, 'visibleOnRecommended': False, 'deleteAfterDays': 1, 'manualCollection': False},
                    'rules': rules}
            if not ex:
                c.post('/api/rules', json_body=body)
                did('Maintainerr rule group "%s" (%s)' % (name, 'DELETE after 1 day' if armed else 'preview only: Do nothing'))
            else:
                cur = []
                for r in ex.get('rules') or []:
                    try:
                        cur.append(norm_rule(json.loads(r.get('ruleJson') or '{}')))
                    except ValueError:
                        cur.append({})
                same = cur == [norm_rule(r) for r in rules] and ex.get('libraryId') == lib['id'] and ex.get('isActive') is True and ex.get('arrAction') == body['arrAction']
                if not same:
                    c.put('/api/rules', json_body=dict(body, id=ex['id']))
                    did('Maintainerr rule group "%s" (%s)' % (name, 'armed: DELETE after 1 day' if armed else 'updated'))
            out.append(name)
    return out


def step_maintainerr(arm=False):
    c = Client(E('OD_MAINTAINERR_URL', 'http://127.0.0.1:6246'))
    settings = wait_for(lambda: c.get('/api/settings'), 'Maintainerr')
    jf, jf_key = jellyfin()
    users = jf.get('/Users')
    admin = next((u for u in users if (u.get('Policy') or {}).get('IsAdministrator')), users[0] if users else {})
    jf_url = 'http://%s:%s' % (LAN, E('OD_JELLYFIN_PORT', '8096'))
    if settings.get('media_server_type') != 'jellyfin':
        c.patch('/api/settings', json_body={'media_server_type': 'jellyfin'})
        did('Maintainerr media server: Jellyfin')
    want = {'jellyfin_url': jf_url, 'jellyfin_api_key': jf_key, 'jellyfin_user_id': admin.get('Id', '')}
    if subset_diff(settings, {k: v for k, v in want.items() if k != 'jellyfin_api_key'}) or not settings.get('jellyfin_api_key'):
        c.post('/api/settings/jellyfin', json_body=want)
        did('Maintainerr Jellyfin connection (%s, admin %s)' % (jf_url, admin.get('Name', '?')))
    seerr = E('SEERR_API_KEY', '')
    if seerr:
        su = 'http://%s:%s' % (LAN, E('OD_SEERR_PORT', '5055'))
        if settings.get('seerr_url') != su or not settings.get('seerr_api_key'):
            c.post('/api/settings/seerr', json_body={'url': su, 'api_key': seerr})
            did('Maintainerr Seerr connection')
    ids = {}
    for kind in ('radarr', 'sonarr'):
        key = E('%s_API_KEY' % kind.upper(), '')
        if not key:
            continue
        body = {'serverName': kind, 'url': 'http://%s:%s' % (LAN, E('OD_%s_PORT' % kind.upper(), '7878' if kind == 'radarr' else '8989')), 'apiKey': key}
        cur = next((x for x in c.get('/api/settings/%s' % kind) or [] if x.get('serverName') == kind), None)
        if not cur:
            c.post('/api/settings/%s' % kind, json_body=body)
            cur = next((x for x in c.get('/api/settings/%s' % kind) or [] if x.get('serverName') == kind), None)
            did('Maintainerr %s server' % kind)
        elif cur.get('url') != body['url']:
            c.put('/api/settings/%s/%s' % (kind, cur['id']), json_body=body)
            did('Maintainerr %s server (url)' % kind)
        ids[kind] = cur and cur.get('id')
    # the on-demand libraries: Jellyfin movie / show libraries whose folders are the *arr root folders
    roots = [r.rstrip('/') for r in E('OD_LIBRARY_ROOTS', '/media/movies,/media/tv').split(',') if r]
    libs = []
    for f in jf.get('/Library/VirtualFolders'):
        locs = [l.rstrip('/') for l in f.get('Locations') or []]
        if f.get('CollectionType') in ('movies', 'tvshows') and any(l in roots for l in locs):
            libs.append({'id': f.get('ItemId'), 'name': f.get('Name'), 'type': f.get('CollectionType')})
    if not libs:
        warn('Maintainerr: no Jellyfin movie/show library uses %s - no rules created' % ', '.join(roots))
    names = maintainerr_groups(c, libs, ids, arm)
    # preview: run each rule group now; with "Do nothing" this only fills the collections
    preview = {}
    for g in c.get('/api/rules') or []:
        if g.get('name') not in names:
            continue
        try:
            c.post('/api/rules/%s/execute' % g['id'])
        except HttpErr as e:
            warn('Maintainerr could not run "%s" now: %s' % (g.get('name'), short(e.body)))
    for _ in range(60):
        st = c.get('/api/rules/execute/status')
        if not (isinstance(st, dict) and (st.get('processingQueue') or st.get('executingRuleGroupId') or st.get('queue') or st.get('pendingRuleGroupIds'))):
            break
        time.sleep(3)
    for g in c.get('/api/rules') or []:
        if g.get('name') not in names:
            continue
        cid = g.get('collectionId') or (g.get('collection') or {}).get('id')
        media = c.get('/api/collections/media/', query={'collectionId': cid}) if cid else []
        preview[g['name']] = {'matches': len(media or []), 'armed': g.get('arrAction') == DELETE}
        say('preview  %-52s %4d title(s) would be removed%s' % (g['name'], len(media or []), '' if g.get('arrAction') == DELETE else '  (not armed: Do nothing)'))
    save_state(maintainerr={'groups': preview, 'libraries': [l['name'] for l in libs]})


# ------------------------------------------------------------------ TrueNAS custom app compose patch (ix-arr, jellyfin)
def step_patch_compose():
    src, dst, services = sys.argv[2], sys.argv[3], [s for s in sys.argv[4].split(',') if s]
    with open(src) as f:
        cfg = json.load(f)
    if not isinstance(cfg, dict) or not isinstance(cfg.get('services'), dict):
        fail('that app has no compose "services" (not a custom app?)', 4)
    new = json.loads(json.dumps(cfg))
    vol = {'type': 'bind', 'source': MOUNT, 'target': MOUNT, 'read_only': True, 'bind': {'propagation': 'rslave'}}
    touched = []
    for name, svc in new['services'].items():
        if not any(name == s or name.startswith(s) for s in services):
            continue
        vols = svc.setdefault('volumes', [])
        have = False
        for v in vols:
            tgt = v.get('target') if isinstance(v, dict) else (v.split(':')[1] if ':' in v else v)
            if tgt and tgt.rstrip('/') == MOUNT:
                have = True
        if not have:
            vols.append(vol)
            touched.append(name)
    a = json.dumps(cfg, indent=2, sort_keys=True).splitlines()
    b = json.dumps(new, indent=2, sort_keys=True).splitlines()
    diff = list(difflib.unified_diff(a, b, 'current', 'proposed', lineterm='', n=2))
    with open(dst, 'w') as f:
        json.dump(new, f)
    print('\n'.join(diff) if diff else '  (no change: the mount is already there)')
    print('SERVICES=' + ','.join(touched))


# ------------------------------------------------------------------ summary
def step_summary():
    s = load_state()
    r, so, p = s.get('radarr', {}), s.get('sonarr', {}), s.get('prowlarr', {})
    am = s.get('altmount', {})
    line = lambda k, v: print('  %-34s %s' % (k, v))
    line('AltMount NNTP login', 'OK' if am.get('nntp_ok') else 'FAILED')
    line('AltMount SABnzbd API / health', '%s / %s' % ('OK' if am.get('sabnzbd_ok') else 'FAILED', am.get('health', '?')))
    for k, v in (('Radarr', r), ('Sonarr', so)):
        cl = v.get('clients_ok', {})
        line('%s download clients' % k, ', '.join('%s %s' % (n, 'OK' if ok else 'FAILED') for n, ok in cl.items()) or 'not checked')
        line('%s indexers' % k, '%s torrent, %s Usenet' % (v.get('torrent_indexers', '?'), v.get('usenet_indexers', '?')))
        line('%s Usenet-first delay' % k, 'ACTIVE (torrents wait %s min)' % E('OD_TORRENT_DELAY_MIN', '10') if v.get('delay_active') else 'not active yet (no Usenet indexer)')
        if v.get('stuck'):
            line('%s stuck imports' % k, '%d (Cleanuparr strikes them: removed + blocklisted + searched again)' % len(v['stuck']))
    line('Prowlarr indexers', '%s torrent, %s Usenet' % (p.get('torrent', '?'), p.get('usenet', '?')))
    line('Prowlarr FlareSolverr proxy', 'OK' if p.get('flaresolverr_ok') else 'FAILED / not tested')
    if p.get('reenabled'):
        line('Prowlarr re-enabled', ', '.join(p['reenabled']))
    m = s.get('maintainerr', {})
    for g, v in (m.get('groups') or {}).items():
        line('Maintainerr', '%s: %d match(es), %s' % (g, v['matches'], 'ARMED' if v['armed'] else 'preview only'))
    for k in ('mount_radarr', 'mount_sonarr', 'mount_jellyfin', 'mount_host'):
        if k in s:
            line('mount listable (%s)' % k[6:], s[k])


STEPS = {'nntp-check': step_nntp_check, 'altmount-config': altmount_first_config, 'altmount': step_altmount,
         'arr': step_arr, 'prowlarr': step_prowlarr, 'prowlarr-sync': step_prowlarr_sync, 'qbit': step_qbit,
         'cleanuparr': step_cleanuparr, 'maintainerr': step_maintainerr, 'maintainerr-arm': lambda: step_maintainerr(True),
         'patch-compose': step_patch_compose, 'summary': step_summary}

if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in STEPS:
        fail('usage: ondemand.py <%s>' % '|'.join(STEPS))
    try:
        STEPS[sys.argv[1]]()
    except HttpErr as e:
        fail('%s: %s' % (e, short(e.body)))
    except (urllib.error.URLError, OSError) as e:
        fail('connection problem: %s' % e)
PY_EOF
chmod 700 "$LIB"
py() { python3 "$LIB" "$@"; }
state_set() { python3 -c 'import json,sys; s=json.load(open(sys.argv[1])); s[sys.argv[2]]=sys.argv[3]; json.dump(s,open(sys.argv[1],"w"))' "$STATE" "$1" "$2"; }

# ------------------------------------------------------------------------------------------------------------------
say "1/12 Preflight"
[ -c /dev/fuse ] || modprobe fuse 2>/dev/null || true
[ -c /dev/fuse ] || die "/dev/fuse is missing: rclone cannot mount (modprobe fuse failed)"
note "/dev/fuse present"
# Radarr/Sonarr MOVE the finished symlink from $IMPORT_HOST into the library. That is a rename only inside one
# filesystem; across ZFS datasets they would copy — i.e. read the whole film through the mount onto tank.
dev_media=$(stat -c %d "$MEDIA/.altmount")
for d in movies tv; do
  [ -d "$MEDIA/$d" ] || continue
  if [ "$(stat -c %d "$MEDIA/$d")" != "$dev_media" ]; then
    warn "$MEDIA/$d is its own ZFS dataset: imports from $IMPORT_HOST would COPY whole files onto tank."
    note "Fix: keep movies/tv as plain folders of the tank/media dataset, or accept copies for $d."
    ask_yn "Continue anyway?" || die "stopped before changing anything"
  fi
done
note "import folder $IMPORT_HOST is on the same filesystem as the libraries"
# the rclone container publishes its FUSE mount back to the host (rshared); the consumers receive it (rslave).
# Docker refuses both unless the host mount holding $BASE is a shared mount (systemd's default on TrueNAS).
prop=$(findmnt -no PROPAGATION --target "$BASE" | head -1)
holder=$(findmnt -no TARGET --target "$BASE" | head -1)
if [ "${prop%%,*}" != shared ]; then
  warn "$holder is mounted '$prop', not 'shared': the mount could not reach Radarr/Sonarr/Jellyfin."
  if ask_yn "Make $holder shared now (mount --make-rshared) and add a TrueNAS Post Init command so it stays after a reboot?"; then
    mount --make-rshared "$holder"
    midclt call initshutdownscript.create "{\"type\": \"COMMAND\", \"command\": \"mount --make-rshared $holder\", \"when\": \"POSTINIT\", \"enabled\": true, \"timeout\": 10, \"comment\": \"evsiu-ondemand: rclone mount propagation\"}" > /dev/null
    note "done: System → Advanced → Init/Shutdown Scripts now has the command"
  else
    die "stopped: the mount needs shared propagation"
  fi
fi
note "mount propagation of $holder: shared"

# ------------------------------------------------------------------------------------------------------------------
say "2/12 Usenet provider"
export USENET_HOST USENET_PORT USENET_SSL USENET_USER USENET_PASS USENET_CONNECTIONS OD_PROVIDER_CHANGED=0
USENET_HOST=$(getkey USENET_HOST "$ENVF"); USENET_PORT=$(getkey USENET_PORT "$ENVF"); USENET_SSL=$(getkey USENET_SSL "$ENVF")
USENET_USER=$(getkey USENET_USER "$ENVF"); USENET_PASS=$(getkey USENET_PASS "$ENVF"); USENET_CONNECTIONS=$(getkey USENET_CONNECTIONS "$ENVF")
if [ "$REENTER_USENET" = 1 ] || [ -z "$USENET_HOST" ] || [ -z "$USENET_USER" ] || [ -z "$USENET_PASS" ]; then
  cat <<'EOF'
  Your Usenet provider's server details (from its website / welcome e-mail).
  Host, port and connections show as you type; username and password stay hidden (Shift+Insert pastes, then Enter).
EOF
  for attempt in 1 2 3; do
    read -rp '  Server host (e.g. news.provider.com): ' USENET_HOST; USENET_HOST=$(printf '%s' "$USENET_HOST" | tr -d '[:space:]')
    read -rp '  Port [563]: ' USENET_PORT; USENET_PORT=${USENET_PORT:-563}
    read -rp '  SSL/TLS? [Y/n] (n only for a plain port such as 119): ' s || true
    case $s in [Nn]*) USENET_SSL=false ;; *) USENET_SSL=true ;; esac
    read -rsp '  Username (hidden): ' USENET_USER; echo; USENET_USER=$(printf '%s' "$USENET_USER" | tr -d '\r\n')
    read -rsp '  Password (hidden): ' USENET_PASS; echo; USENET_PASS=$(printf '%s' "$USENET_PASS" | tr -d '\r\n')
    read -rp '  Connections your plan allows [20]: ' USENET_CONNECTIONS; USENET_CONNECTIONS=${USENET_CONNECTIONS:-20}
    [[ $USENET_PORT =~ ^[0-9]+$ && $USENET_CONNECTIONS =~ ^[0-9]+$ ]] || { warn "port and connections must be numbers"; continue; }
    if [ "$USENET_SSL" = true ]; then how=TLS; else how="a plain connection"; fi
    note "checking the login with the provider over $how (NNTP AUTHINFO) …"
    if py nntp-check; then
      for k in USENET_HOST USENET_PORT USENET_SSL USENET_USER USENET_PASS USENET_CONNECTIONS; do setkey "$ENVF" "$k" "${!k}"; done
      OD_PROVIDER_CHANGED=1
      note "saved to $ENVF (0600)"
      break
    fi
    [ "$attempt" = 3 ] && die "the provider refused the details 3 times; nothing was saved"
    note "try again"
  done
else
  note "provider $USENET_HOST:$USENET_PORT (saved; --usenet to change) — checking the login …"
  py nntp-check || die "the saved provider login fails now: re-run with --usenet"
fi
# generated once: AltMount admin + SABnzbd key (exactly 32 chars) + WebDAV + JWT, Cleanuparr admin
for k in ALTMOUNT_API_KEY:32 ALTMOUNT_ADMIN_PASSWORD:24 ALTMOUNT_WEBDAV_PASSWORD:32 ALTMOUNT_JWT_SECRET:64 CLEANUPARR_PASSWORD:24; do
  [ -n "$(getkey "${k%%:*}" "$ENVF")" ] || setkey "$ENVF" "${k%%:*}" "$(gen "${k##*:}")"
done
[ -n "$(getkey ALTMOUNT_ADMIN_USER "$ENVF")" ] || setkey "$ENVF" ALTMOUNT_ADMIN_USER evsiu
[ -n "$(getkey ALTMOUNT_WEBDAV_USER "$ENVF")" ] || setkey "$ENVF" ALTMOUNT_WEBDAV_USER rclone
[ -n "$(getkey CLEANUPARR_USER "$ENVF")" ] || setkey "$ENVF" CLEANUPARR_USER evsiu
for k in ALTMOUNT_API_KEY ALTMOUNT_ADMIN_USER ALTMOUNT_ADMIN_PASSWORD ALTMOUNT_WEBDAV_USER ALTMOUNT_WEBDAV_PASSWORD CLEANUPARR_USER CLEANUPARR_PASSWORD QBIT_USER QBIT_PASSWORD; do
  export "$k=$(getkey "$k" "$ENVF")"
done
note "admin passwords for AltMount / Cleanuparr are generated and kept in $ENVF"

# ------------------------------------------------------------------------------------------------------------------
say "3/12 The apps already running"
export RADARR_API_KEY SONARR_API_KEY PROWLARR_API_KEY SEERR_API_KEY JELLYFIN_API_KEY SPORTARR_KEY
RADARR_API_KEY=$(xml_key radarr); SONARR_API_KEY=$(xml_key sonarr); PROWLARR_API_KEY=$(xml_key prowlarr); SPORTARR_KEY=$(xml_key sportarr)
SEERR_API_KEY=$(python3 -c "import json;print(json.load(open('$APPDATA/seerr/settings.json'))['main']['apiKey'])" 2>/dev/null || true)
JELLYFIN_API_KEY=$(getkey JELLYFIN_API_KEY "$EVSIU_ENV")
for k in RADARR_API_KEY SONARR_API_KEY PROWLARR_API_KEY SEERR_API_KEY JELLYFIN_API_KEY SPORTARR_KEY; do
  if [ -n "${!k}" ]; then note "${k%_KEY}: key found"; else warn "${k%_KEY}: no key found"; fi
done
[ -n "$RADARR_API_KEY" ] && [ -n "$SONARR_API_KEY" ] || die "Radarr/Sonarr config.xml not found under $APPDATA"
C_RADARR=$(cname radarr); C_SONARR=$(cname sonarr); C_JELLYFIN=$(cname jellyfin)
[ -n "$C_RADARR" ] && [ -n "$C_SONARR" ] || die "Radarr/Sonarr containers not running"
export OD_RADARR_MEDIA_DEST OD_SONARR_MEDIA_DEST
OD_RADARR_MEDIA_DEST=$(media_dest "$C_RADARR"); OD_SONARR_MEDIA_DEST=$(media_dest "$C_SONARR")
note "containers: $C_RADARR ($OD_RADARR_MEDIA_DEST), $C_SONARR ($OD_SONARR_MEDIA_DEST), ${C_JELLYFIN:-no jellyfin}"
[ -n "$OD_RADARR_MEDIA_DEST" ] && [ -n "$OD_SONARR_MEDIA_DEST" ] || die "Radarr/Sonarr do not mount $MEDIA"
SPORTARR_PORT=$(sed -n 's:.*<Port>\(.*\)</Port>.*:\1:p' "$(app_xml sportarr)" 2>/dev/null | head -1 || true)
SPORTARR_PORT=${SPORTARR_PORT:-1867}

# ------------------------------------------------------------------------------------------------------------------
say "4/12 Images (deploy/.env.example versions)"
pull() { docker pull -q "$1" > /dev/null 2>&1; }
ALTMOUNT_IMAGE=$(getkey ALTMOUNT_IMAGE "$ENVF")
if [ -z "$ALTMOUNT_IMAGE" ] || ! pull "$ALTMOUNT_IMAGE"; then
  ALTMOUNT_IMAGE=""
  for repo in $ALTMOUNT_CANDIDATES; do
    if pull "$repo:$ALTMOUNT_TAG"; then ALTMOUNT_IMAGE=$repo:$ALTMOUNT_TAG; break; fi
    note "$repo:$ALTMOUNT_TAG not found"
  done
  [ -n "$ALTMOUNT_IMAGE" ] || die "no AltMount $ALTMOUNT_TAG image found in $ALTMOUNT_CANDIDATES"
  setkey "$ENVF" ALTMOUNT_IMAGE "$ALTMOUNT_IMAGE"
fi
pull "$RCLONE_IMAGE" || { note "$RCLONE_IMAGE not available: using $RCLONE_STOCK"; RCLONE_IMAGE=$RCLONE_STOCK; }
for img in "$RCLONE_IMAGE" "$FLARESOLVERR_IMAGE" "$MAINTAINERR_IMAGE" "$CLEANUPARR_IMAGE"; do
  pull "$img" || die "cannot pull $img (Docker Hub / GHCR reachable?)"
done
note "AltMount $ALTMOUNT_IMAGE, rclone, FlareSolverr, Maintainerr, Cleanuparr pulled"

# ------------------------------------------------------------------------------------------------------------------
say "5/12 Install / update the TrueNAS app '$APP'"
export OD_STATE=$STATE OD_MOUNT=$MOUNT OD_LAN_HOST=$LAN OD_IMPORT_DIR=/media/.altmount/completed OD_LIBRARY_DIR=/media
if [ ! -f "$BASE/altmount/config.yaml" ]; then
  py altmount-config "$BASE/altmount/config.yaml"; chown 568:568 "$BASE/altmount/config.yaml"
  OD_PROVIDER_CHANGED=0   # the provider (with its password) is in the first-run config already
fi
OBSCURED=$(printf '%s' "$ALTMOUNT_WEBDAV_PASSWORD" | docker run --rm -i --entrypoint rclone "$RCLONE_IMAGE" obscure -)
[ -n "$OBSCURED" ] || die "rclone obscure failed"
umask 077
printf 'JWT_SECRET=%s\n' "$(getkey ALTMOUNT_JWT_SECRET "$ENVF")" > "$BASE/altmount.env"
printf 'RCLONE_CONFIG_USENET_PASS=%s\n' "$OBSCURED" > "$BASE/rclone.env"
umask 022
unset OBSCURED
AM_PORT=$(pick_port evsiu-altmount 8080 3000 3001 3002 3010) || die "no free port for AltMount"
FS_PORT=$(pick_port evsiu-flaresolverr 8191 8191 8192 8193 8291) || die "no free port for FlareSolverr"
MT_PORT=$(pick_port evsiu-maintainerr 6246 6246 6247 6248) || die "no free port for Maintainerr"
CL_PORT=$(pick_port evsiu-cleanuparr 11011 11011 11012 11013) || die "no free port for Cleanuparr"
# (OD_*_URL may be preset: the sandbox test points them at fakes)
export OD_ALTMOUNT_PORT=$AM_PORT OD_FS_PORT=$FS_PORT OD_ALTMOUNT_URL=${OD_ALTMOUNT_URL:-http://127.0.0.1:$AM_PORT} \
  OD_MAINTAINERR_URL=${OD_MAINTAINERR_URL:-http://127.0.0.1:$MT_PORT} OD_CLEANUPARR_URL=${OD_CLEANUPARR_URL:-http://127.0.0.1:$CL_PORT}
note "ports: AltMount $AM_PORT, FlareSolverr $FS_PORT, Maintainerr $MT_PORT, Cleanuparr $CL_PORT"
COMPOSE=$BASE/compose.yml
cat > "$COMPOSE.in" <<'COMPOSE_EOF'
# evsiu on-demand (TrueNAS custom app "evsiu-ondemand", written by deploy/truenas/ondemand-install.sh).
# altmount: Usenet → WebDAV + SABnzbd API (the *arrs' download client); rclone: FUSE mount of that WebDAV at the
# same absolute path on the host and in every consumer (symlinks in the library point into it).
services:
  altmount:
    image: __ALTMOUNT_IMAGE__
    container_name: evsiu-altmount
    restart: unless-stopped
    env_file:
      - __BASE__/altmount.env
    environment:
      PUID: "568"
      PGID: "568"
      TZ: America/Phoenix
      PORT: "8080"
    volumes:
      - __BASE__/altmount:/config
      - __MEDIA__:/media                    # import_dir /media/.altmount/completed + health library_dir /media
      - type: bind
        source: __MOUNT__
        target: __MOUNT__
        read_only: true
        bind:
          propagation: rslave               # sees rclone's mount (AltMount stats the symlink targets)
    ports:
      - "__AM_PORT__:8080"
    healthcheck:
      test: ["CMD-SHELL", "wget -q --spider http://127.0.0.1:8080/live || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 30s
    mem_limit: 2g
    mem_reservation: 256m
    logging: &logging
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

  rclone:
    image: __RCLONE_IMAGE__
    container_name: evsiu-rclone
    restart: unless-stopped
    depends_on:
      altmount:
        condition: service_healthy
        restart: true
    cap_add: [SYS_ADMIN]
    devices: ["/dev/fuse:/dev/fuse"]
    security_opt: ["apparmor:unconfined"]
    env_file:
      - __BASE__/rclone.env                 # RCLONE_CONFIG_USENET_PASS (obscured)
    environment:
      TZ: America/Phoenix
      RCLONE_CONFIG_USENET_TYPE: webdav
      RCLONE_CONFIG_USENET_URL: http://altmount:8080/webdav/
      RCLONE_CONFIG_USENET_VENDOR: other
      RCLONE_CONFIG_USENET_USER: __WEBDAV_USER__
    volumes:
      - type: bind
        source: __MOUNT__
        target: __MOUNT__
        bind:
          propagation: rshared              # the mount made in here reaches the host and every rslave consumer
      - __BASE__/rclone-cache:/cache        # VFS cache on the apps NVMe pool (vfs/ + vfsMeta/usenet/)
    # rclone creates its cache 0700/0600 as root; evsiu-cinema (uid 568) reads only the range metadata (vfsMeta,
    # server/src/playback/vfscache.ts), so a loop keeps that part world-readable. The cached video (vfs/) stays private.
    entrypoint: ["/bin/sh", "-c"]
    command:
      - >-
        if grep -q ' fuse.rclone ' /proc/mounts; then fusermount3 -uz __MOUNT__ 2>/dev/null || true; fi;
        (while :; do chmod -R a+rX /cache/vfsMeta 2>/dev/null; sleep 30; done) &
        exec rclone mount usenet: __MOUNT__
        --allow-other --allow-non-empty --links --use-cookies
        --uid 568 --gid 568 --umask 002
        --vfs-cache-mode full --cache-dir /cache
        --vfs-cache-max-size 30G --vfs-cache-max-age 3h --vfs-cache-min-free-space 20G
        --vfs-read-chunk-size 32M --buffer-size 64M --vfs-read-ahead 256M
        --dir-cache-time 1s --poll-interval 0
        --log-level INFO
    healthcheck:
      test: ["CMD-SHELL", "grep -q ' __MOUNT__ fuse.rclone ' /proc/mounts && ls __MOUNT__ >/dev/null"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 20s
    stop_grace_period: 30s
    mem_limit: 2g
    mem_reservation: 128m
    logging: *logging

  flaresolverr:
    image: __FLARESOLVERR_IMAGE__
    container_name: evsiu-flaresolverr
    restart: unless-stopped
    environment:
      LOG_LEVEL: info
      TZ: America/Phoenix
    ports:
      - "__FS_PORT__:8191"
    mem_limit: 1g
    mem_reservation: 128m
    logging: *logging

  maintainerr:
    image: __MAINTAINERR_IMAGE__
    container_name: evsiu-maintainerr
    restart: unless-stopped
    user: "568:568"
    environment:
      TZ: America/Phoenix
    volumes:
      - __BASE__/maintainerr:/opt/data
    ports:
      - "__MT_PORT__:6246"
    mem_limit: 512m
    mem_reservation: 128m
    logging: *logging

  cleanuparr:
    image: __CLEANUPARR_IMAGE__
    container_name: evsiu-cleanuparr
    restart: unless-stopped
    environment:
      PUID: "568"
      PGID: "568"
      TZ: America/Phoenix
      UMASK: "002"
    volumes:
      - __BASE__/cleanuparr:/config
    ports:
      - "__CL_PORT__:11011"
    healthcheck:
      test: ["CMD-SHELL", "curl -fsS http://127.0.0.1:11011/health >/dev/null || exit 1"]
      interval: 60s
      timeout: 5s
      retries: 3
      start_period: 30s
    mem_limit: 512m
    mem_reservation: 128m
    logging: *logging
COMPOSE_EOF
python3 - "$COMPOSE.in" "$COMPOSE" <<PY
import sys
t = open(sys.argv[1]).read()
for k, v in {'__ALTMOUNT_IMAGE__': '$ALTMOUNT_IMAGE', '__RCLONE_IMAGE__': '$RCLONE_IMAGE', '__FLARESOLVERR_IMAGE__': '$FLARESOLVERR_IMAGE',
             '__MAINTAINERR_IMAGE__': '$MAINTAINERR_IMAGE', '__CLEANUPARR_IMAGE__': '$CLEANUPARR_IMAGE', '__BASE__': '$BASE',
             '__MEDIA__': '$MEDIA', '__MOUNT__': '$MOUNT', '__AM_PORT__': '$AM_PORT', '__FS_PORT__': '$FS_PORT',
             '__MT_PORT__': '$MT_PORT', '__CL_PORT__': '$CL_PORT', '__WEBDAV_USER__': '$ALTMOUNT_WEBDAV_USER'}.items():
    t = t.replace(k, v)
open(sys.argv[2], 'w').write(t)
PY
rm -f "$COMPOSE.in"
compose_json=$(python3 -c 'import json,sys; print(json.dumps(open(sys.argv[1]).read()))' "$COMPOSE")
if midclt call app.query "[[\"name\",\"=\",\"$APP\"]]" | grep -q "\"name\": *\"$APP\""; then
  printf '[\"%s\", {\"custom_compose_config_string\": %s}]' "$APP" "$compose_json" | tn_job app.update > /dev/null
  note "app updated"
else
  if ! printf '[{\"app_name\": \"%s\", \"custom_app\": true, \"custom_compose_config_string\": %s}]' "$APP" "$compose_json" | tn_job app.create > /dev/null 2> "$BASE/create.err"; then
    tail -n 5 "$BASE/create.err" 2>/dev/null | cut -c1-300
    echo "--- why Docker refused (from /var/log/app_lifecycle.log) ---"
    tail -n 1 /var/log/app_lifecycle.log 2>/dev/null | sed 's/\\n/\n/g' | grep -E 'Error|error|invalid|denied|failed|propagation' | cut -c1-500 || true
    die "app create failed"
  fi
  note "app created"
fi
for _ in $(seq 1 60); do
  findmnt -t fuse.rclone -no TARGET "$MOUNT" > /dev/null 2>&1 && curl -fs "$OD_ALTMOUNT_URL/live" > /dev/null && break
  sleep 3
done
curl -fs "$OD_ALTMOUNT_URL/live" > /dev/null || { docker logs --tail 30 evsiu-altmount 2>&1 | sed -E 's/(pass(word)?|key|token|secret)[=:][^ ]+/\1=…/Ig'; die "AltMount not healthy"; }
note "AltMount up on :$AM_PORT"

# ------------------------------------------------------------------------------------------------------------------
say "6/12 The rclone mount on the host"
if findmnt -t fuse.rclone -no TARGET "$MOUNT" > /dev/null 2>&1 && ls "$MOUNT" > /dev/null 2>&1; then
  note "$MOUNT is a live rclone mount (host view)"
  state_set mount_host OK
else
  docker logs --tail 30 evsiu-rclone 2>&1 | sed -E 's/(pass(word)?|key|token|secret)[=:][^ ]+/\1=…/Ig' || true
  die "the rclone mount did not appear on the host at $MOUNT (logs above; ondemand-diagnose.sh shows more)"
fi

# ------------------------------------------------------------------------------------------------------------------
say "7/12 Let Radarr, Sonarr and Jellyfin see the mount at $MOUNT"
need=()
listable "$C_RADARR" || need+=("$C_RADARR")
listable "$C_SONARR" || need+=("$C_SONARR")
[ -n "$C_JELLYFIN" ] && { listable "$C_JELLYFIN" || need+=("$C_JELLYFIN"); }
# Bazarr probes every library file (ffprobe) and searches subtitles only for files it can open: the library entries are
# symlinks into this mount, so without it Bazarr logs "Path does not exist" and finds nothing (2026-10-29)
C_BAZARR=$(cname bazarr)
[ -n "$C_BAZARR" ] && { listable "$C_BAZARR" || need+=("$C_BAZARR"); }
declare -A by_project=()
for c in "${need[@]}"; do
  p=$(project_of "$c"); s=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$c")
  by_project[$p]="${by_project[$p]:+${by_project[$p]},}$s"
done
for p in "${!by_project[@]}"; do
  app=${p#ix-}; services=${by_project[$p]}
  custom=$(midclt call app.get_instance "$app" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("custom_app"))' 2>/dev/null || echo False)
  if [ "$custom" != True ]; then
    cat <<EOF
  "$app" is a TrueNAS catalog app: add the mount in its form (the script cannot set propagation there):
    Apps → $app → Edit → Storage Configuration → Additional Storage → Add
      Type: Host Path · Mount Path: $MOUNT · Host Path: $MOUNT · Read Only: ✓ → Update
  (A catalog app sees the mount as it was when the app started: restart $app after the evsiu-ondemand app restarts.)
EOF
    read -rp "  Press Enter when $app has been updated (or type skip): " a || true
    continue
  fi
  ts=$(date +%Y%m%d-%H%M%S)
  backup=$BASE/backups/$app-compose-$ts.json
  midclt call app.config "$app" > "$backup"
  echo; note "proposed change to the TrueNAS app \"$app\" (only the volumes of: $services):"
  out=$(py patch-compose "$backup" "$BASE/backups/$app-compose-$ts.new.json" "$services") || die "could not read $app's compose (backup: $backup)"
  printf '%s\n' "$out" | grep -v '^SERVICES='
  if ask_yn "Apply it to \"$app\" (its containers restart once)?"; then
    payload=$(python3 -c 'import json,sys; print(json.dumps({"custom_compose_config": json.load(open(sys.argv[1]))}))' "$BASE/backups/$app-compose-$ts.new.json")
    printf '["%s", %s]' "$app" "$payload" | tn_job app.update > /dev/null
    cat >> "$BASE/ROLLBACK.txt" <<EOF
# $ts: added $MOUNT (read-only, rslave) to $services of the TrueNAS app "$app". Undo:
midclt call -j app.update $app "\$(python3 -c 'import json,sys; print(json.dumps({"custom_compose_config": json.load(open(sys.argv[1]))}))' $backup)"
EOF
    note "updated; backup $backup, undo command in $BASE/ROLLBACK.txt"
  else
    cat <<EOF
  Skipped. To do it by hand: Apps → $app → Edit → in the YAML, under each of $services, add to "volumes":
      - type: bind
        source: $MOUNT
        target: $MOUNT
        read_only: true
        bind:
          propagation: rslave
EOF
  fi
done
sleep 5
C_RADARR=$(cname radarr); C_SONARR=$(cname sonarr); C_JELLYFIN=$(cname jellyfin)
for c in radarr sonarr jellyfin bazarr; do
  n=$(cname "$c"); [ -n "$n" ] || continue
  for _ in 1 2 3 4 5 6 7 8 9 10; do listable "$n" && break; sleep 3; n=$(cname "$c"); done
  if listable "$n"; then r=OK; note "docker exec $n ls $MOUNT: OK"; else r=FAILED; warn "$n cannot list $MOUNT"; fi
  state_set "mount_$c" "$r"
done
export OD_RADARR_MEDIA_DEST OD_SONARR_MEDIA_DEST
OD_RADARR_MEDIA_DEST=$(media_dest "$C_RADARR"); OD_SONARR_MEDIA_DEST=$(media_dest "$C_SONARR")

# ------------------------------------------------------------------------------------------------------------------
say "8/12 AltMount: provider, SABnzbd API, WebDAV, symlink imports"
py altmount || warn "AltMount verification failed (see above)"

# ------------------------------------------------------------------------------------------------------------------
say "9/12 Prowlarr: FlareSolverr, indexers"
set +e; py prowlarr; rc=$?; set -e
while [ "$rc" = 3 ]; do
  cat <<EOF

  Prowlarr has no Usenet indexer yet, so everything still comes from torrents. Add yours:
    1. Open http://$LAN:9696 → Indexers → "+ Add Indexer"
    2. Search for your indexer's name (or "Generic Newznab" with its API URL) and pick it
    3. Paste its API key (from the indexer's website → profile/API), leave "Sync Profile" on Standard
    4. Test → Save
EOF
  read -rp "  Press Enter when it is added (or type skip): " a || a=skip
  [ "$a" = skip ] && break
  set +e; py prowlarr; rc=$?; set -e
done
if [ "$rc" = 0 ]; then
  py prowlarr-sync || warn "Sonarr/Radarr did not get the Usenet indexer yet (Prowlarr → Settings → Apps → Sync App Indexers)"
fi

# ------------------------------------------------------------------------------------------------------------------
say "10/12 Radarr and Sonarr: AltMount first (priority 1), qBittorrent second, Usenet-first delay"
export OD_TORRENT_DELAY_MIN=10
arr_rc=0
py arr radarr || arr_rc=1
py arr sonarr || arr_rc=1
[ "$arr_rc" = 0 ] || warn "a download client test failed (see above)"

# ------------------------------------------------------------------------------------------------------------------
say "11/12 Torrent hygiene: qBittorrent and Cleanuparr"
export OD_QBIT_PORT=8095 OD_QBIT_URL=${OD_QBIT_URL:-http://127.0.0.1:8095} OD_QBIT_CHANGED=0 OD_QBIT_WHITELIST=0
qbit_ok=0
# a stored login is tried silently; without one Edison is asked even if qBittorrent lets localhost in without a
# password, because Cleanuparr connects from a Docker network and needs the real login
if [ "$REENTER_QBIT" = 0 ] && [ -n "$QBIT_USER" ] && py qbit > "$BASE/qbit-try.log" 2>&1; then cat "$BASE/qbit-try.log"; qbit_ok=1; fi
rm -f "$BASE/qbit-try.log"
if [ "$qbit_ok" = 0 ] && [ "${OD_SKIP_QBIT:-0}" != 1 ]; then
  echo "  qBittorrent's Web UI login (the one you use at http://$LAN:8095). Hidden while typing."
  for attempt in 1 2 3; do
    read -rsp '  qBittorrent username (hidden): ' QBIT_USER; echo
    read -rsp '  qBittorrent password (hidden): ' QBIT_PASSWORD; echo
    export QBIT_USER QBIT_PASSWORD
    if py qbit; then
      setkey "$ENVF" QBIT_USER "$QBIT_USER"; setkey "$ENVF" QBIT_PASSWORD "$QBIT_PASSWORD"; OD_QBIT_CHANGED=1; qbit_ok=1
      if ask_yn "Also let qBittorrent skip the login for this NAS's Docker networks (172.16.0.0/12)? Not needed; default No"; then
        OD_QBIT_WHITELIST=1 py qbit
      fi
      break
    fi
    [ "$attempt" = 3 ] && warn "qBittorrent login refused 3 times: its preferences were not changed"
  done
fi
py cleanuparr || warn "Cleanuparr setup incomplete (see above)"

# ------------------------------------------------------------------------------------------------------------------
say "12/12 Maintainerr: keep-while-watching eviction (MAINTAINERR.md)"
export OD_JELLYFIN_PORT=8096 OD_SEERR_PORT=5055
if [ "$ARM" = 1 ]; then py maintainerr-arm; else py maintainerr; fi || warn "Maintainerr setup incomplete (see above)"
if [ "$ARM" = 0 ] && python3 -c 'import json,sys; g=json.load(open(sys.argv[1])).get("maintainerr",{}).get("groups",{}); sys.exit(0 if g and not all(v["armed"] for v in g.values()) else 1)' "$STATE"; then
  cat <<EOF

  The rules above run in PREVIEW ("Do nothing"): the counts are what they would remove, including titles you
  downloaded before. Check the lists at http://$LAN:$MT_PORT → Collections; tag anything to keep with
  "evsiu-keep" in Radarr/Sonarr. Arming makes Maintainerr delete matches after 1 day in the collection.
EOF
  if ask_yn "Arm the rules now?"; then py maintainerr-arm; else note "left in preview; arm later with: bash $0 --arm"; fi
fi

# ------------------------------------------------------------------------------------------------------------------
say "Done — summary"
py summary
if [ -f "$EVSIU_ENV" ]; then
  [ -n "$SPORTARR_KEY" ] && setkey "$EVSIU_ENV" SPORTARR_API_KEY "$SPORTARR_KEY"
  chown 568:568 "$EVSIU_ENV"; chmod 600 "$EVSIU_ENV"
  if [ -n "$SPORTARR_KEY" ]; then note "evsiu-cinema app.env: SPORTARR_API_KEY written"; else warn "Sportarr key not found: SPORTARR_API_KEY not set"; fi
fi
unset USENET_PASS QBIT_PASSWORD ALTMOUNT_ADMIN_PASSWORD ALTMOUNT_WEBDAV_PASSWORD CLEANUPARR_PASSWORD
cat <<EOF

  AltMount UI      http://$LAN:$AM_PORT   (user $(getkey ALTMOUNT_ADMIN_USER "$ENVF"), password in $ENVF)
  Maintainerr      http://$LAN:$MT_PORT
  Cleanuparr       http://$LAN:$CL_PORT   (user $(getkey CLEANUPARR_USER "$ENVF"), password in $ENVF)
  FlareSolverr     http://$LAN:$FS_PORT
  Mount            $MOUNT   (VFS cache $CACHE, max 60G / 12h)

  evsiu-cinema reads (install.sh r6 sets these; non-secret):
    RCLONE_MOUNT_ROOT=$MOUNT
    WARM_ROOTS=$MOUNT
    RCLONE_VFS_META_DIR=/rclone-meta          ($CACHE/vfsMeta/usenet, read-only)
    MAINTAINERR_URL=http://$LAN:$MT_PORT       (MAINTAINERR_API_KEY: none — Maintainerr has no API auth)
    SPORTARR_URL=http://$LAN:$SPORTARR_PORT   (SPORTARR_API_KEY written to app.env above)
    ANDROID_APK_DIR=/apk
  Then re-run the evsiu-cinema installer so it mounts $MOUNT and the VFS metadata.
  Undo the change to other apps: $BASE/ROLLBACK.txt.   Health later: ondemand-diagnose.sh
EOF

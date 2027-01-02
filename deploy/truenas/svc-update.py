#!/usr/bin/env python3
"""Keep the NAS's services on the versions in deploy/.env.example (the one list Renovate keeps current).

Run as root on the TrueNAS host (by cron, or `systemd-run python3 svc-update.py apply` from an SSH session: a process left
behind by `sudo` loses the right to start programs once the SSH session ends, every docker call then fails with ENOSYS):
  python3 svc-update.py plan                 what would change (default; changes nothing)
  python3 svc-update.py apply                change it: one service at a time, only while nothing plays
  python3 svc-update.py rollback APP         put APP's compose back as it was before the last change
  python3 svc-update.py install-cron         copy itself to the appdata folder and run `apply` nightly (UPDATE_HOUR)

For each TrueNAS *custom* app (compose), every service whose image is one of the listed services gets the listed tag.
TrueNAS *catalog* apps (Jellyfin, Sportarr from the TrueNAS catalog) are upgraded through TrueNAS when the catalog has
a newer version. Never touched: images built here (evsiu/*, e.g. the fixed AltMount), anything in HOLD (default:
Gluetun, whose :latest follows its main branch), and services not in the list.

Each app (all its changes in one update, since TrueNAS redeploys the whole app): wait until nothing plays (Jellyfin /Sessions + the app's stream requests in the last 3 minutes), back up
the app's compose, switch the tag, wait up to 3 minutes for the container to run (and be healthy if it has a check),
else put the backup back. After rclone or AltMount changes, every container that uses the rclone mount and lost it
("Transport endpoint is not connected") is restarted. The log is in STATE/log.

Settings (env, or /mnt/apps/appdata/evsiu-cinema/app.env): SVC_ENV_URL (where the list is read; default this repo's
integration branch), SVC_GITHUB_TOKEN (a private repo), SVC_HOLD=KEY,KEY (keys of .env.example to leave alone),
UPDATE_HOUR (cron hour, default 4).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request

APPDATA = os.environ.get('APPDATA_DIR', '/mnt/apps/appdata')
APP_ENV = f'{APPDATA}/evsiu-cinema/app.env'
STATE = os.environ.get('SVC_STATE', f'{APPDATA}/evsiu-cinema/svc-update')
REPO = os.environ.get('SVC_REPO', 'evsiu/evsiu-cinema')
WAIT_S = int(os.environ.get('SVC_HEALTH_TIMEOUT', '180'))
IDLE_WAIT_MIN = int(os.environ.get('SVC_IDLE_WAIT_MIN', '120'))

# .env.example key -> image repository (registry host dropped). Only these are managed.
KEYS = {
    'GLUETUN_TAG': 'qmcgaw/gluetun',
    'QBITTORRENT_TAG': 'linuxserver/qbittorrent',
    'RCLONE_TAG': 'rclone/rclone',
    'JELLYFIN_TAG': 'jellyfin/jellyfin',
    'SEERR_TAG': 'seerr-team/seerr',
    'RADARR_TAG': 'linuxserver/radarr',
    'SONARR_TAG': 'linuxserver/sonarr',
    'PROWLARR_TAG': 'linuxserver/prowlarr',
    'BAZARR_TAG': 'linuxserver/bazarr',
    'SPORTARR_TAG': 'sportarr/sportarr',
    'FLARESOLVERR_TAG': 'flaresolverr/flaresolverr',
    'RECYCLARR_TAG': 'recyclarr/recyclarr',
    'CLEANUPARR_TAG': 'cleanuparr/cleanuparr',
    'MAINTAINERR_TAG': 'maintainerr/maintainerr',
    'FASTCHANNELS_TAG': 'kineticman/fastchannels',
    'DIUN_TAG': 'crazymax/diun',
}
DEFAULT_HOLD = 'GLUETUN_TAG'
RCLONE = ('rclone/rclone', 'evsiu/evsiu-cinema-rclone')  # stock, and evsiu's own build (deploy/rclone)
MOUNT_USERS = (*RCLONE, 'kipsilabs/altmount', 'javi11/altmount')


def log(msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    try:
        os.makedirs(STATE, exist_ok=True)
        with open(f'{STATE}/log', 'a') as f:
            f.write(line + '\n')
    except OSError:
        pass


def env_file(path=APP_ENV):
    out = {}
    try:
        for line in open(path):
            m = re.match(r'^([A-Z0-9_]+)=(.*)$', line.rstrip('\n'))
            if m:
                out[m[1]] = m[2]
    except OSError:
        pass
    return out


def setting(name, default=''):
    return os.environ.get(name) or env_file().get(name) or default


def parse_list(text):
    """*_TAG values of .env.example (a value runs to the first space or #)."""
    tags = {}
    for line in text.splitlines():
        m = re.match(r'^([A-Z0-9_]+_TAG)=([^\s#]+)', line)
        if m:
            tags[m[1]] = m[2]
    return tags


def fetch_list():
    src = setting('SVC_ENV_FILE')
    if src:
        return parse_list(open(src).read())
    url = setting('SVC_ENV_URL', f'https://api.github.com/repos/{REPO}/contents/deploy/.env.example?ref=integration')
    req = urllib.request.Request(url, headers={'Accept': 'application/vnd.github.raw', 'User-Agent': 'evsiu-svc-update'})
    token = setting('SVC_GITHUB_TOKEN')
    if token:
        req.add_header('Authorization', f'token {token}')
    with urllib.request.urlopen(req, timeout=30) as r:
        return parse_list(r.read().decode())


def split_image(image):
    """'lscr.io/linuxserver/radarr:latest@sha256:…' -> ('linuxserver/radarr', 'latest')."""
    ref = image.split('@', 1)[0]
    head, _, last = ref.rpartition('/')
    if ':' in last:
        last, tag = last.split(':', 1)
    else:
        tag = 'latest'
    parts = (head.split('/') if head else []) + [last]
    if len(parts) > 1 and ('.' in parts[0] or ':' in parts[0] or parts[0] == 'localhost'):
        parts = parts[1:]
    if len(parts) > 1 and parts[0] == 'library':
        parts = parts[1:]
    return '/'.join(parts), tag


def with_tag(image, tag):
    ref = image.split('@', 1)[0]
    head, _, last = ref.rpartition('/')
    return f"{head + '/' if head else ''}{last.split(':', 1)[0]}:{tag}"


def plan_custom(apps_configs, targets, hold):
    """apps_configs: {app: compose dict}. Returns [(app, service, old_image, new_image, key)]."""
    by_repo = {repo: key for key, repo in KEYS.items()}
    changes = []
    for app, cfg in sorted(apps_configs.items()):
        for svc, spec in sorted((cfg.get('services') or {}).items()):
            image = (spec or {}).get('image') or ''
            if not image or image.startswith('evsiu/') or '-evsiu' in image:
                continue
            repo, tag = split_image(image)
            key = by_repo.get(repo)
            if not key or key in hold or key not in targets:
                continue
            want = targets[key]
            if tag != want or '@' in image:
                changes.append((app, svc, image, with_tag(image, want), key))
    # rclone (the mount) last, so a remount happens once, after everything else
    return sorted(changes, key=lambda c: (split_image(c[2])[0] in MOUNT_USERS, c[0], c[1]))


# ---------------------------------------------------------------- TrueNAS + Docker
def client():
    from truenas_api_client import Client  # only on the NAS
    return Client()


def sh(*args, timeout=60):
    # TrueNAS can refuse to start a program for a moment (OSError ENOSYS seen right after an app upgrade): retry
    for attempt in range(6):
        try:
            r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
            return r.returncode, (r.stdout + r.stderr).strip()
        except OSError as e:
            err = e
            time.sleep(10)
        except subprocess.TimeoutExpired:
            return 124, 'timed out'
    return 127, f'could not run {args[0]}: {err}'


def container_of(app, svc):
    _, out = sh('docker', 'ps', '-a', '--format', '{{.Names}}',
                '--filter', f'label=com.docker.compose.project=ix-{app}', '--filter', f'label=com.docker.compose.service={svc}')
    return out.splitlines()[0] if out else ''


def container_ok(name):
    _, out = sh('docker', 'inspect', '-f', '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}', name)
    parts = out.split()
    return (parts[0] == 'running' and (len(parts) == 1 or parts[1] == 'healthy')) if parts else False, out


def wait_ok(name):
    t = 0
    while t < WAIT_S:
        ok, state = container_ok(name)
        if ok:
            return True
        if state.startswith(('exited', 'dead')) or 'unhealthy' in state:
            time.sleep(10)
            ok, state = container_ok(name)
            if not ok and (state.startswith(('exited', 'dead')) or 'unhealthy' in state):
                return False
        time.sleep(5)
        t += 5
    return container_ok(name)[0]


def playing():
    """Who is playing: Jellyfin sessions with something on, and the app's stream requests in the last 3 minutes."""
    who = []
    env = env_file()
    key = env.get('JELLYFIN_API_KEY', '')
    base = env.get('JELLYFIN_URL', '') or f"http://{env.get('NAS_IP', '127.0.0.1')}:8096"
    if key:
        try:
            req = urllib.request.Request(f'{base.rstrip("/")}/Sessions?activeWithinSeconds=300',
                                         headers={'Authorization': f'MediaBrowser Token="{key}"'})
            with urllib.request.urlopen(req, timeout=10) as r:
                for s in json.load(r):
                    if s.get('NowPlayingItem'):
                        who.append(f"{s.get('UserName', '?')} on {s.get('DeviceName', '?')}")
        except Exception as e:  # Jellyfin down = nobody can be watching through it, but say so
            log(f'  (Jellyfin sessions unreadable: {e})')
    code, out = sh('docker', 'logs', '--since', '3m', 'evsiu-cinema', timeout=30)
    if code == 127:
        who.append('unknown (docker did not run)')
    n = len(re.findall(r'/api/(stream|livehls|audiohls|hls)/', out))
    if n:
        who.append(f'{n} app stream requests in the last 3 min')
    return who


DEPLOY_QUIET_S = int(os.environ.get('SVC_DEPLOY_QUIET_S', '600'))


def recent_deploy():
    """An app deploy in the last DEPLOY_QUIET_S seconds (last-deploy.txt is written by every deploy): let it settle first."""
    try:
        age = time.time() - os.path.getmtime(f'{APPDATA}/evsiu-cinema/last-deploy.txt')
    except OSError:
        return []
    if age < DEPLOY_QUIET_S:
        return [f'evsiu-cinema deployed {int(age)} s ago (quiet for {DEPLOY_QUIET_S} s)']
    return []


def wait_idle():
    deadline = time.time() + IDLE_WAIT_MIN * 60
    while True:
        who = playing() + recent_deploy()
        if not who:
            return True
        if time.time() > deadline:
            log(f'  still playing after {IDLE_WAIT_MIN} min ({"; ".join(who)}): stopping, the next run tries again')
            return False
        log(f'  waiting, playing now: {"; ".join(who)}')
        time.sleep(120)


def mount_dependents():
    """Containers that see the rclone mount (a bind under the rclone container's rshared mount source)."""
    _, names = sh('docker', 'ps', '--format', '{{.Names}}')
    sources, infos = [], {}
    for n in names.split():
        _, js = sh('docker', 'inspect', n)
        try:
            info = json.loads(js)[0]
        except (ValueError, IndexError):
            continue
        infos[n] = info
        if split_image(info['Config']['Image'])[0] in RCLONE:
            sources += [m['Source'] for m in info.get('Mounts', []) if m.get('Propagation') == 'rshared']
    deps = []
    for n, info in infos.items():
        for m in info.get('Mounts', []):
            if any(m['Source'] == s or m['Source'].startswith(s.rstrip('/') + '/') for s in sources) and \
                    split_image(info['Config']['Image'])[0] not in RCLONE:
                deps.append((n, m['Destination']))
                break
    return deps


def heal_mounts():
    time.sleep(20)
    for name, dest in mount_dependents():
        code, out = sh('docker', 'exec', name, 'ls', dest, timeout=30)
        if code != 0 and ('not connected' in out or 'Input/output' in out or 'No such' in out):
            log(f'  {name} lost the mount ({out.splitlines()[-1] if out else code}): restarting it')
            sh('docker', 'restart', name, timeout=180)


def run_job(c, method, *args, timeout=1200):
    """Start a TrueNAS job and poll it (waiting through the client with job=True hung once after the job finished)."""
    jid = c.call(method, *args)
    end = time.time() + timeout
    while time.time() < end:
        j = c.call('core.get_jobs', [['id', '=', jid]])
        state = j[0]['state'] if j else 'GONE'
        if state == 'SUCCESS':
            return
        if state in ('FAILED', 'ABORTED', 'GONE'):
            raise RuntimeError(f"{method} {args[0]}: {state} {(j[0].get('error') or '')[:300] if j else ''}")
        time.sleep(3)
    raise RuntimeError(f'{method} {args[0]}: still running after {timeout} s')


def custom_configs(c):
    out = {}
    for a in c.call('app.query', [['custom_app', '=', True]], {'select': ['name', 'state']}):
        if a.get('state') == 'RUNNING':
            out[a['name']] = c.call('app.config', a['name'])
    return out


def catalog_upgrades(c, hold):
    """Catalog apps with a newer catalog version whose image is a listed service."""
    ups = []
    for a in c.call('app.query', [['custom_app', '=', False]], {'select': ['name', 'upgrade_available', 'active_workloads']}):
        if not a.get('upgrade_available'):
            continue
        images = [split_image(x)[0] for x in (a.get('active_workloads') or {}).get('images', [])]
        keys = [k for k, repo in KEYS.items() if repo in images]
        if keys and not set(keys) & hold:
            ups.append((a['name'], keys[0]))
    return ups


def apply_app(c, app, changes):
    """All of one app's changes in one app.update (TrueNAS redeploys the whole app on every update)."""
    os.makedirs(f'{STATE}/backups', exist_ok=True)
    cfg = c.call('app.config', app)
    backup = f"{STATE}/backups/{app}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    json.dump(cfg, open(backup, 'w'), indent=1)
    shutil.copy(backup, f'{STATE}/backups/{app}-last.json')
    todo = []
    for svc, old, new in changes:
        code, out = sh('docker', 'pull', '-q', new, timeout=900)
        if code != 0:
            log(f'  {new}: pull failed ({out[-200:]}), skipped')
            continue
        cfg['services'][svc]['image'] = new
        todo.append((svc, old, new))
        log(f'  {app}/{svc}: {old} -> {new}')
    if not todo:
        return 0, len(changes)
    run_job(c, 'app.update', app, {'custom_compose_config': cfg})
    bad = [svc for svc, _, _ in todo if not (container_of(app, svc) and wait_ok(container_of(app, svc)))]
    if not bad:
        log(f'  {app}: {", ".join(s for s, _, _ in todo)} up on the new versions')
        return len(todo), len(changes) - len(todo)
    log(f'  {app}: {", ".join(bad)} did not come up: putting {backup} back')
    run_job(c, 'app.update', app, {'custom_compose_config': json.load(open(backup))})
    return 0, len(changes)


def cmd_plan(apply=False):
    hold = {k for k in setting('SVC_HOLD', DEFAULT_HOLD).split(',') if k}
    targets = fetch_list()
    with client() as c:
        changes = plan_custom(custom_configs(c), targets, hold)
        ups = catalog_upgrades(c, hold)
        if not changes and not ups:
            log('everything is on the listed versions')
            return 0
        for app, svc, old, new, key in changes:
            log(f'{"apply" if apply else "plan"}: {app}/{svc} {old} -> {new} ({key})')
        for app, key in ups:
            log(f'{"apply" if apply else "plan"}: catalog app {app} has a newer catalog version ({key})')
        if not apply:
            return 0
        failed = 0
        for app, key in ups:
            if not wait_idle():
                return 1
            log(f'  catalog app {app}: upgrading')
            try:
                run_job(c, 'app.upgrade', app, {})
                log(f'  {app} upgraded')
            except Exception as e:
                failed += 1
                log(f'  {app} upgrade failed: {e}')
        by_app = {}
        for app, svc, old, new, key in changes:
            by_app.setdefault(app, []).append((svc, old, new))
        # the app holding the rclone mount last (plan order), so a remount happens once, after everything else
        for app in sorted(by_app, key=lambda a: any(split_image(n)[0] in MOUNT_USERS for _, _, n in by_app[a])):
            if not wait_idle():
                return 1
            ok, bad = apply_app(c, app, by_app[app])
            failed += bad
            if ok:  # a redeployed app may have restarted rclone/AltMount: give every mount user its mount back
                heal_mounts()
        log(f'done: {len(changes) + len(ups) - failed} changed, {failed} failed')
        return 1 if failed else 0


def cmd_rollback(app):
    path = f'{STATE}/backups/{app}-last.json'
    with client() as c:
        if not wait_idle():
            return 1
        run_job(c, 'app.update', app, {'custom_compose_config': json.load(open(path))})
    log(f'{app}: back to {path}')
    return 0


def cmd_install_cron():
    os.makedirs(STATE, exist_ok=True)
    dest = f'{STATE}/svc-update.py'
    shutil.copy(os.path.abspath(__file__), dest)
    hour = setting('UPDATE_HOUR', '4')
    command = f'python3 {dest} apply >> {STATE}/cron.out 2>&1'
    with client() as c:
        for j in c.call('cronjob.query', [['description', '=', 'evsiu: service updates']]):
            c.call('cronjob.delete', j['id'])
        c.call('cronjob.create', {'user': 'root', 'command': command, 'description': 'evsiu: service updates',
                                  'schedule': {'minute': '30', 'hour': hour, 'dom': '*', 'month': '*', 'dow': '*'},
                                  'enabled': True, 'stdout': False, 'stderr': True})
    log(f'cron: {command} daily at {hour}:30')
    return 0


if __name__ == '__main__':
    what = sys.argv[1] if len(sys.argv) > 1 else 'plan'
    if what == 'plan':
        sys.exit(cmd_plan(False))
    if what == 'apply':
        sys.exit(cmd_plan(True))
    if what == 'rollback' and len(sys.argv) > 2:
        sys.exit(cmd_rollback(sys.argv[2]))
    if what == 'install-cron':
        sys.exit(cmd_install_cron())
    print(__doc__)
    sys.exit(2)

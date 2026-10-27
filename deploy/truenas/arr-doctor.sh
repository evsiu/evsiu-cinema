#!/usr/bin/env bash
# evsiu arr doctor — read-only "why can't Sonarr / Radarr get this?" (run as root in System → Shell):
#   bash /mnt/tank/backups/incoming/arr-doctor.sh "Title" [movie|show]
# Changes nothing and prints no key or password. It asks the apps what they would do:
#   1  Prowlarr: every indexer (enabled? failing? its own Test), and what each returns for the title
#   2  Sonarr / Radarr: health warnings, download clients (and their Test), which indexers were synced into them,
#      quality profiles, delay profiles
#   3  the title in Sonarr / Radarr: monitored? which episodes / the film are missing, blocklist entries
#   4  an interactive search for the first missing episode / the film, with the REASON every release was rejected
# "Missing from disk" only means "monitored and no file yet": it is not an error. Part 4 says why nothing was grabbed.
set -uo pipefail
echo "evsiu arr doctor r1 (2026-10-26)"
APPS=${OD_APPS_ROOT:-/mnt/apps}
APPDATA=$APPS/appdata
TITLE=${1:-}
KIND=${2:-}
[ -n "$TITLE" ] || { echo 'usage: arr-doctor.sh "Title" [movie|show]'; exit 2; }
[ "$(id -u)" = 0 ] || [ -n "${OD_SKIP_ROOT:-}" ] || { echo "run as root (sudo -i first)"; exit 1; }
cname() { docker ps --format '{{.Names}}' --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -1; }
key() { sed -n 's:.*<ApiKey>\(.*\)</ApiKey>.*:\1:p' "$APPDATA/$1/config.xml" 2>/dev/null | head -1; }
# address of an app: a published host port, else the container's own IP and default port
addr() { # service default-port
  local n p ip
  n=$(cname "$1"); [ -n "$n" ] || n=$(docker ps --format '{{.Names}}' 2>/dev/null | grep -x "$1" | head -1)
  if [ -n "$n" ]; then
    p=$(docker inspect -f "{{range \$p, \$b := .HostConfig.PortBindings}}{{if eq \$p \"$2/tcp\"}}{{(index \$b 0).HostPort}}{{end}}{{end}}" "$n" 2>/dev/null)
    if [ -n "$p" ]; then echo "http://127.0.0.1:$p"; return; fi
    ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$n" 2>/dev/null | awk '{print $1}')
    [ -n "$ip" ] && echo "http://$ip:$2" && return
  fi
  echo ""
}
export TITLE KIND
export SONARR_URL=${SONARR_URL:-$(addr sonarr 8989)} RADARR_URL=${RADARR_URL:-$(addr radarr 7878)} PROWLARR_URL=${PROWLARR_URL:-$(addr prowlarr 9696)}
export SONARR_KEY=${SONARR_KEY:-$(key sonarr)} RADARR_KEY=${RADARR_KEY:-$(key radarr)} PROWLARR_KEY=${PROWLARR_KEY:-$(key prowlarr)}
python3 - <<'PY'
import datetime, json, os, re, urllib.request, urllib.error, urllib.parse
E = os.environ.get
OK, BAD, WARN, DOT = '\033[32mOK\033[0m  ', '\033[31mFAIL\033[0m', '\033[33mWARN\033[0m', '    '
def say(t): print('\n\033[1;36m== %s\033[0m' % t)
def p(mark, msg): print('  %s %s' % (mark, msg))

class App:
    def __init__(s, name, url, key, ver):
        s.name, s.url, s.key, s.ver = name, (url or '').rstrip('/'), key, ver
    @property
    def ready(s): return bool(s.url and s.key)
    def get(s, path, q=None, timeout=60):
        return s.call('GET', path, None, q, timeout)
    def call(s, m, path, body=None, q=None, timeout=60):
        url = '%s/api/%s%s' % (s.url, s.ver, path) + ('?' + urllib.parse.urlencode(q, doseq=True) if q else '')
        h = {'X-Api-Key': s.key, 'Accept': 'application/json'}
        data = None
        if body is not None: data, h['Content-Type'] = json.dumps(body).encode(), 'application/json'
        try:
            with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h, method=m), timeout=timeout) as r:
                t = r.read().decode('utf8', 'replace')
                return r.status, (json.loads(t) if t.strip() else None)
        except urllib.error.HTTPError as e:
            t = e.read().decode('utf8', 'replace')[:600]
            try: return e.code, json.loads(t)
            except Exception: return e.code, t
        except Exception as e:
            return 0, str(e)

PR = App('Prowlarr', E('PROWLARR_URL'), E('PROWLARR_KEY'), 'v1')
SO = App('Sonarr', E('SONARR_URL'), E('SONARR_KEY'), 'v3')
RA = App('Radarr', E('RADARR_URL'), E('RADARR_KEY'), 'v3')
TITLE, KIND = E('TITLE'), E('KIND')
verdicts = []   # (severity, text): the summary at the end
lst = lambda x: x if isinstance(x, list) else []
errtext = lambda r: r if isinstance(r, str) else '; '.join(x.get('errorMessage', '') for x in lst(r) if isinstance(x, dict))

def reach(a):
    if not a.ready:
        p(DOT, '%s: not found here (no container / API key); skipped' % a.name); return False
    st, _ = a.get('/system/status')
    if st != 200:
        p(BAD, '%s does not answer at %s (HTTP %s)' % (a.name, a.url, st or 'no connection')); verdicts.append(('FAIL', '%s unreachable' % a.name)); return False
    p(OK, '%s answers' % a.name); return True

# ---------------------------------------------------------------- 1 Prowlarr
say('1 · Prowlarr: indexers')
if reach(PR):
    ixs = lst(PR.get('/indexer')[1])
    stat = {x.get('indexerId'): x for x in lst(PR.get('/indexerstatus')[1]) if isinstance(x, dict)}
    if not ixs:
        p(BAD, 'Prowlarr has NO indexers'); verdicts.append(('FAIL', 'Prowlarr has no indexers at all: nothing can be found'))
    usenet = [i for i in ixs if i.get('protocol') == 'usenet' and i.get('enable')]
    torrent = [i for i in ixs if i.get('protocol') == 'torrent' and i.get('enable')]
    p(DOT, 'enabled: %d usenet, %d torrent' % (len(usenet), len(torrent)))
    if ixs and not usenet:
        p(WARN, 'no ENABLED Usenet indexer: a listing you see on the NZBgeek site is not in Prowlarr (Indexers → Add → NZBgeek → API key)')
        verdicts.append(('WARN', 'NZBgeek (or any Usenet indexer) is not enabled in Prowlarr: Sonarr/Radarr never ask it'))
    for i in ixs:
        s = stat.get(i.get('id'), {})
        extra = ''
        if s.get('disabledTill'):
            extra = '  AUTO-DISABLED by Prowlarr after failures until %s' % s['disabledTill']
            verdicts.append(('FAIL', '%s is auto-disabled after failures (until %s)' % (i.get('name'), s['disabledTill'])))
        mark = OK if i.get('enable') and not s.get('disabledTill') else (BAD if i.get('enable') else DOT)
        p(mark, '%-22s %-8s %s%s' % (i.get('name'), i.get('protocol'), 'enabled' if i.get('enable') else 'OFF', extra))
    for i in ixs:  # each indexer's own Test (nothing is saved)
        if not i.get('enable'): continue
        st, r = PR.call('POST', '/indexer/test', i, timeout=90)
        if st in (200, 204): p(OK, 'test %s: ok' % i.get('name'))
        else:
            p(BAD, 'test %s: %s' % (i.get('name'), errtext(r)[:220])); verdicts.append(('FAIL', 'indexer %s fails its test: %s' % (i.get('name'), errtext(r)[:120])))
    cats = ['2000'] if KIND == 'movie' else (['5000'] if KIND == 'show' else ['2000', '5000'])
    st, res = PR.get('/search', {'query': TITLE, 'type': 'search', 'categories': cats}, timeout=180)
    res = lst(res)
    by = {}
    for r in res: by.setdefault(r.get('indexer'), []).append(r)
    say('1b · Prowlarr search for "%s"' % TITLE)
    p(DOT, '%d release(s) from %d indexer(s)' % (len(res), len(by)))
    for ix, rs in sorted(by.items(), key=lambda x: -len(x[1])):
        p(OK, '%-22s %3d  e.g. %s' % (ix, len(rs), (rs[0].get('title') or '')[:90]))
    for i in ixs:
        if i.get('enable') and i.get('name') not in by: p(DOT, '%-22s   0  (nothing for this query)' % i.get('name'))
    if not res: verdicts.append(('FAIL', 'no indexer returned anything for "%s" (exact title? category mapping?)' % TITLE))

# ---------------------------------------------------------------- 2 Sonarr / Radarr plumbing
def plumbing(a):
    say('2 · %s: health, download clients, indexers, profiles' % a.name)
    if not reach(a): return
    h = lst(a.get('/health')[1])
    for x in h:
        p(BAD if x.get('type') == 'error' else WARN, '%s: %s' % (x.get('source'), re.sub(r'\s+', ' ', x.get('message', ''))[:200]))
        if x.get('type') == 'error': verdicts.append(('FAIL', '%s health: %s' % (a.name, x.get('message', '')[:140])))
    if not h: p(OK, 'no health warnings')
    dcs = lst(a.get('/downloadclient')[1])
    if not any(d.get('enable') for d in dcs):
        p(BAD, 'NO enabled download client: releases can be found but never sent anywhere'); verdicts.append(('FAIL', '%s has no enabled download client' % a.name))
    protos = set()
    for d in dcs:
        if d.get('enable'): protos.add(d.get('protocol'))
        st, r = a.call('POST', '/downloadclient/test', d, timeout=60)
        ok = st in (200, 204)
        p(OK if ok else BAD, '%-22s %-8s %s%s' % (d.get('name'), d.get('protocol'), 'enabled' if d.get('enable') else 'OFF', '' if ok else '   TEST FAILED: ' + errtext(r)[:160]))
        if d.get('enable') and not ok: verdicts.append(('FAIL', '%s download client "%s" fails its test' % (a.name, d.get('name'))))
    ixs = lst(a.get('/indexer')[1])
    if not ixs: p(BAD, 'no indexers synced into %s (Prowlarr → Settings → Apps → %s → Sync)' % (a.name, a.name)); verdicts.append(('FAIL', 'no indexers are synced into %s' % a.name))
    for i in ixs:
        flags = [label for k, label in (('enableRss', 'RSS'), ('enableAutomaticSearch', 'auto-search'), ('enableInteractiveSearch', 'interactive')) if i.get(k)]
        p(OK if i.get('enableAutomaticSearch') and i.get('enableInteractiveSearch') else WARN, '%-22s %-8s %s' % (i.get('name'), i.get('protocol'), ', '.join(flags) or 'ALL SEARCH TYPES OFF'))
        if not i.get('enableAutomaticSearch'): verdicts.append(('WARN', '%s: indexer %s has automatic search off, so "search missing" skips it' % (a.name, i.get('name'))))
    for proto in sorted({i.get('protocol') for i in ixs if i.get('protocol')}):
        if proto not in protos:
            p(BAD, '%s has %s indexers but no enabled %s download client' % (a.name, proto, proto))
            verdicts.append(('FAIL', '%s: %s releases cannot be downloaded because there is no %s download client (Usenet needs AltMount / SABnzbd as a client)' % (a.name, proto, proto)))
    for q in lst(a.get('/qualityprofile')[1]):
        allowed = []
        def walk(items):
            for it in items:
                if it.get('allowed'): allowed.append((it.get('quality') or {}).get('name') or it.get('name'))
                walk(it.get('items') or [])
        walk(q.get('items') or [])
        p(DOT, 'profile "%s": allows %s; upgrades %s; min custom-format score %s' % (q.get('name'), ', '.join(x for x in allowed if x)[:150] or 'nothing', 'on' if q.get('upgradeAllowed') else 'off', q.get('minFormatScore')))
    for d in lst(a.get('/delayprofile')[1]):
        if d.get('usenetDelay') or d.get('torrentDelay'):
            p(WARN, 'delay profile: waits %s min (usenet) / %s min (torrent) before grabbing' % (d.get('usenetDelay'), d.get('torrentDelay')))
            verdicts.append(('WARN', '%s delays grabs by %s / %s minutes' % (a.name, d.get('usenetDelay'), d.get('torrentDelay'))))

def release_report(a, params, label):
    st, rels = a.get('/release', params, timeout=240)
    rels = lst(rels)
    say('4 · %s: interactive search for %s' % (a.name, label))
    p(DOT, '%d release(s) returned' % len(rels))
    if not rels:
        p(BAD, 'the search returned nothing: the indexers did not answer this query (title / numbering / category); see part 1')
        verdicts.append(('FAIL', '%s: its own search for %s returned 0 releases' % (a.name, label))); return
    ok = [r for r in rels if not r.get('rejected')]
    p(OK if ok else BAD, '%d approved, %d rejected' % (len(ok), len(rels) - len(ok)))
    if not ok: verdicts.append(('FAIL', '%s: every release for %s was rejected (the reasons are in part 4)' % (a.name, label)))
    reasons = {}
    for r in rels:
        for x in r.get('rejections') or []: reasons[x] = reasons.get(x, 0) + 1
    for x, n in sorted(reasons.items(), key=lambda t: -t[1])[:8]: p(DOT, '%3d x %s' % (n, x[:150]))
    for r in sorted(rels, key=lambda r: (bool(r.get('rejected')), -(r.get('customFormatScore') or 0)))[:8]:
        q = ((r.get('quality') or {}).get('quality') or {}).get('name', '?')
        p(OK if not r.get('rejected') else DOT, '%-9s %6.1f GB  %-14s %s' % (q, (r.get('size') or 0) / 1e9, (r.get('indexer') or '')[:14], (r.get('title') or '')[:80]))
        for x in (r.get('rejections') or [])[:2]: p(DOT, '       -> %s' % x[:140])

def clean(s): return re.sub(r'[^a-z0-9]+', ' ', (s or '').lower()).strip()
want = clean(TITLE)
for a in (SO, RA):
    if (a is SO and KIND == 'movie') or (a is RA and KIND == 'show'): continue
    if a.ready: plumbing(a)

if SO.ready and KIND != 'movie':
    ser = lst(SO.get('/series')[1])
    hit = [s for s in ser if clean(s.get('title')) == want] or [s for s in ser if want in clean(s.get('title'))]
    say('3 · Sonarr: "%s"' % TITLE)
    if not hit:
        p(WARN, 'not a series in Sonarr (add it from Cinema, or Sonarr → Add New)')
    else:
        s = hit[0]; sid = s['id']
        p(OK if s.get('monitored') else BAD, '%s (%s): %s, %s' % (s['title'], s.get('year'), 'monitored' if s.get('monitored') else 'NOT MONITORED', s.get('status')))
        if not s.get('monitored'): verdicts.append(('FAIL', 'the series is not monitored in Sonarr'))
        eps = lst(SO.get('/episode', {'seriesId': sid})[1])
        now = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        aired = lambda e: bool(e.get('airDateUtc')) and e['airDateUtc'] <= now
        missing = [e for e in eps if e.get('monitored') and not e.get('hasFile') and aired(e)]
        unmon = [e for e in eps if not e.get('monitored') and not e.get('hasFile') and aired(e)]
        p(DOT, '%d episodes: %d on disk, %d monitored + aired + missing, %d aired + unmonitored + no file' % (len(eps), sum(1 for e in eps if e.get('hasFile')), len(missing), len(unmon)))
        if unmon: p(WARN, '%d aired episode(s) are UNMONITORED: Sonarr never searches those' % len(unmon)); verdicts.append(('WARN', '%d aired episodes of this series are unmonitored in Sonarr (never searched)' % len(unmon)))
        bl = SO.get('/blocklist', {'page': 1, 'pageSize': 200})[1]
        mine = [b for b in (bl or {}).get('records', []) if b.get('seriesId') == sid] if isinstance(bl, dict) else []
        if mine: p(WARN, '%d release(s) of this series are BLOCKLISTED (a failed or removed download blocklists that exact release)' % len(mine)); verdicts.append(('WARN', '%d releases of this series are blocklisted' % len(mine)))
        qu = SO.get('/queue', {'pageSize': 200, 'seriesIds': sid})[1]
        p(DOT, '%d item(s) in the queue for it' % (len(qu.get('records', [])) if isinstance(qu, dict) else 0))
        tgt = (missing or unmon)[:1]
        if tgt: release_report(SO, {'episodeId': tgt[0]['id']}, 'S%02dE%02d' % (tgt[0].get('seasonNumber', 0), tgt[0].get('episodeNumber', 0)))
        else: p(OK, 'nothing missing')

if RA.ready and KIND != 'show':
    mv = lst(RA.get('/movie')[1])
    hit = [m for m in mv if clean(m.get('title')) == want] or [m for m in mv if want in clean(m.get('title'))]
    say('3 · Radarr: "%s"' % TITLE)
    if not hit:
        p(WARN, 'not a movie in Radarr')
    else:
        m = hit[0]
        p(OK if m.get('monitored') else BAD, '%s (%s): %s, %s, file: %s' % (m['title'], m.get('year'), 'monitored' if m.get('monitored') else 'NOT MONITORED', m.get('status'), 'yes' if m.get('hasFile') else 'no'))
        if not m.get('monitored'): verdicts.append(('FAIL', 'the film is not monitored in Radarr'))
        if not m.get('isAvailable'):
            p(WARN, 'Radarr says it is NOT available yet (minimum availability: %s): no search before then' % m.get('minimumAvailability'))
            verdicts.append(('WARN', 'minimum availability "%s" holds the search back until release' % m.get('minimumAvailability')))
        bl = RA.get('/blocklist', {'page': 1, 'pageSize': 200})[1]
        mine = [b for b in (bl or {}).get('records', []) if b.get('movieId') == m['id']] if isinstance(bl, dict) else []
        if mine: p(WARN, '%d release(s) of this film are BLOCKLISTED' % len(mine)); verdicts.append(('WARN', '%d releases of this film are blocklisted' % len(mine)))
        if not m.get('hasFile'): release_report(RA, {'movieId': m['id']}, m['title'])

say('SUMMARY')
if not verdicts: print('  Nothing wrong at the plumbing level: if it still does not grab, the part 4 reasons above say why.')
seen = set()
for sev, t in verdicts:
    if t in seen: continue
    seen.add(t); p(BAD if sev == 'FAIL' else WARN, t)
PY

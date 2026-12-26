# Live check of PR 431: fetch ONE real episode whose TMDB number runs on across seasons, time it, then remove only what this test added.
# Runs on the server:  type naruto.py | ssh truenas sudo -n python3 -u - <step>      steps, in this order: guard  snap  fetch  after  remove
#   guard   is anyone playing? (Jellyfin sessions, paused ones too, and the app's own streams in the last 2 min). Exit 3 = busy: do nothing
#   snap    read only: what the server has of the show, saved to SNAP. Never overwrites an earlier snapshot
#   fetch   asks the app for the episode like the Play button, and times every step. Refuses if the episode already has a file, or was already asked for
#   after   read only: every difference from the snapshot
#   remove  undoes only what the snapshot proves was not there. Anything else that changed is listed and left alone
import json, os, sys, time, subprocess, urllib.request, urllib.error
B = 'http://127.0.0.1:8473'
TMDB, TVDB, EP = 31910, 79824, 'tmdbep-31910-4-74'   # Naruto Shippuden; the friend's "S4 · E74"
TID = 'tmdb-tv-%d' % TMDB
SNAP = '/tmp/evsiu-pr431-snap.json'; MARK = '/tmp/evsiu-pr431-fetched.json'
SID = None
def say(*a): print(time.strftime('%H:%M:%S'), *a); sys.stdout.flush()
def app(path, body=None, method=None, timeout=180):
    h = {'content-type': 'application/json'} if body is not None else {}
    if SID: h['x-evsiu-session'] = SID
    r = urllib.request.Request(B + path, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method or ('POST' if body is not None else 'GET'))
    with urllib.request.urlopen(r, timeout=timeout) as f: t = f.read(); return json.loads(t) if t else None
def login():
    global SID
    SID = app('/api/login', {'profileId': [p for p in app('/api/profiles') if p['isAdmin']][0]['id']})['session']
# keys stay inside the container and are never printed
JS = r'''const [u,m,p,b]=process.argv.slice(1),e=process.env;const base={sonarr:e.SONARR_URL,jf:e.JELLYFIN_URL}[u];
const h=u==='jf'?{Authorization:`MediaBrowser Token="${e.JELLYFIN_API_KEY}"`}:{'X-Api-Key':e.SONARR_API_KEY};if(b)h['content-type']='application/json';
fetch(base.replace(/\/$/,'')+p,{method:m,headers:h,body:b||undefined}).then(async r=>{const t=await r.text();if(!r.ok){console.error(r.status+' '+t.slice(0,200));process.exit(1)}process.stdout.write(t||'null')}).catch(x=>{console.error(String(x));process.exit(1)})'''
def up(u, p, method='GET', body=None):
    o = subprocess.run(['docker', 'exec', 'evsiu-cinema', 'node', '-e', JS, u, method, p] + ([json.dumps(body)] if body is not None else []), capture_output=True, text=True, timeout=90)
    if o.returncode: raise RuntimeError(o.stderr[:300])
    return json.loads(o.stdout)
def playing():
    n = 0
    for s in up('jf', '/Sessions?ActiveWithinSeconds=600'):
        if s.get('NowPlayingItem'): n += 1; say('playing on', s.get('DeviceName'))
    o = subprocess.run("docker logs --since 120s evsiu-cinema 2>&1 | grep -cE '/api/(stream|livehls)/'", shell=True, capture_output=True, text=True)
    k = int(o.stdout.strip() or 0); say('app stream requests in 2 min:', k)
    return n + (k > 0)
def state():
    s = [x for x in up('sonarr', '/api/v3/series') if x.get('tvdbId') == TVDB]
    if not s: return {'series': None, 'episodes': {}, 'queue': []}
    s = s[0]; q = up('sonarr', '/api/v3/queue?page=1&pageSize=500').get('records', [])
    return {'series': {k: s.get(k) for k in ('id', 'title', 'path', 'added', 'monitored', 'monitorNewItems', 'seriesType', 'qualityProfileId', 'tags')} | {'seasons': {str(x['seasonNumber']): x['monitored'] for x in s['seasons']}},
            'episodes': {str(e['id']): {'n': 'S%dE%d' % (e['seasonNumber'], e['episodeNumber']), 'abs': e.get('absoluteEpisodeNumber'), 'title': e.get('title'), 'monitored': e['monitored'], 'file': e.get('episodeFileId') or 0} for e in up('sonarr', '/api/v3/episode?seriesId=%d' % s['id'])},
            'queue': sorted(x['id'] for x in q if x.get('seriesId') == s['id'])}
def load(p): return json.load(open(p))
def diff(a, b):
    """[(what, episode id or None, before, now)]"""
    out = []
    if bool(a['series']) != bool(b['series']): return [('series', None, a['series'] and a['series']['title'], b['series'] and b['series']['title'])]
    for k in (b['series'] or {}):
        if a['series'].get(k) != b['series'][k]: out.append(('series.' + k, None, a['series'].get(k), b['series'][k]))
    for i in sorted(set(a['episodes']) | set(b['episodes']), key=int):
        x, y = a['episodes'].get(i), b['episodes'].get(i)
        if not x or not y: out.append(('episode listed', i, bool(x), bool(y))); continue
        for k in ('monitored', 'file'):
            if x[k] != y[k]: out.append((k + ' ' + y['n'], i, x[k], y[k]))
    if a['queue'] != b['queue']: out.append(('queue', None, a['queue'], b['queue']))
    return out
def show(d):
    for x in d: say('  changed:', x[0], '| before', x[2], '| now', x[3])
    if not d: say('  nothing differs from the snapshot')
def step(name):
    if name == 'guard':
        n = playing(); say('BUSY' if n else 'IDLE'); return 3 if n else 0
    if name == 'snap':
        if os.path.exists(SNAP): say('STOP: a snapshot already exists, it is kept:', SNAP); return 1
        s = state(); json.dump(s, open(SNAP, 'w'))
        say('series in Sonarr:', json.dumps(s['series']))
        say('episodes:', len(s['episodes']), '| with a file:', [e['n'] for e in s['episodes'].values() if e['file']], '| monitored:', len([1 for e in s['episodes'].values() if e['monitored']]), '| in the queue:', s['queue'])
        login(); r = app('/api/status/%s?episode=%s' % (TID, EP)); say('the app says about', EP, ':', json.dumps(r.get('event')))
        return 0
    if name == 'fetch':
        if not os.path.exists(SNAP): say('STOP: run snap first'); return 1
        if os.path.exists(MARK): say('STOP: this test already fetched once'); return 1
        a = load(SNAP)
        if diff(a, state()): say('STOP: something changed since the snapshot'); show(diff(a, state())); return 1
        if playing(): say('STOP: someone is playing'); return 3
        login(); st = app('/api/status/%s?episode=%s' % (TID, EP))['event']
        if st['step'] == 'ready': say('STOP: this episode is already on the server, so it is not ours'); return 1
        if a['queue']: say('STOP: the show has downloads running that are not ours'); return 1
        t = time.time(); json.dump({'at': t}, open(MARK, 'w'))
        r = app('/api/request', {'titleId': TID, 'episodeId': EP}); say('asked; the app says', json.dumps(r.get('event') or r)[:200])
        last = None; since = t; ev = {}
        while time.time() - t < 600:
            ev = app('/api/status/%s?episode=%s&heal=1' % (TID, EP))['event']; k = (ev['step'], ev.get('message'))
            if k != last: say('  %6.1f s  %s | %s   (the one before took %.1f s)' % (time.time() - t, k[0], k[1], time.time() - since)); last = k; since = time.time()
            if ev['step'] in ('ready', 'failed'): break
            time.sleep(1)
        say('RESULT', ev.get('step'), 'after %.1f s' % (time.time() - t)); return step('after') or (0 if ev.get('step') == 'ready' else 1)
    if name == 'after':
        a, b = load(SNAP), state(); d = diff(a, b); show(d)
        for i, e in b['episodes'].items():
            if e['file'] and e['file'] != a['episodes'].get(i, {}).get('file', 0): say('  new file:', e['n'], '| absolute', e['abs'], '|', e['title'], '|', up('sonarr', '/api/v3/episodefile/%d' % e['file']).get('relativePath'))
        return 0
    if name == 'remove':
        if not (os.path.exists(SNAP) and os.path.exists(MARK)): say('STOP: this test fetched nothing'); return 1
        if playing(): say('STOP: someone is playing'); return 3
        a = load(SNAP); b = state(); d = diff(a, b); show(d)
        if not a['series']:
            # the whole show was absent: take the entry out, but only if it was added after this test asked for it
            s = b['series']
            if s:
                import calendar
                added = calendar.timegm(time.strptime(s['added'][:19], '%Y-%m-%dT%H:%M:%S'))
                if added < load(MARK)['at'] - 60: say('LEFT ALONE: the entry is older than this test'); return 1
                extra = [e['n'] for e in b['episodes'].values() if e['file']]
                if len(extra) > 1: say('LEFT ALONE: more than one episode has a file', extra); return 1
                if s['id']: up('sonarr', '/api/v3/series/%d?deleteFiles=true&addImportListExclusion=false' % s['id'], 'DELETE')
                say('removed the show entry this test added, with its', len(extra), 'file')
        else:
            files = [x for x in d if x[0].startswith('file ')]; mon = [x for x in d if x[0].startswith('monitored ')]
            new = [x for x in files if not x[2] and x[3]]
            if len(files) == 1 and len(new) == 1:
                i, f = new[0][1], new[0][3]
                if [x for x in mon if x[1] == i]: up('sonarr', '/api/v3/episode/monitor', 'PUT', {'episodeIds': [int(i)], 'monitored': a['episodes'][i]['monitored']}); say('put back monitored =', a['episodes'][i]['monitored'], 'on', b['episodes'][i]['n'])
                up('sonarr', '/api/v3/episodefile/%d' % f, 'DELETE'); say('removed the one file this test added:', b['episodes'][i]['n'])
            elif files or mon: say('LEFT ALONE: not exactly one new file, so it is not clear what is ours')
        time.sleep(8); left = diff(a, state()); say('differences left:'); show(left); return 1 if left else 0
    say('unknown step'); return 2
if __name__ == '__main__': sys.exit(step(sys.argv[1] if len(sys.argv) > 1 else ''))

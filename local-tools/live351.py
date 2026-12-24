# Live check of PR 351 (save to a device, removals). One throwaway film only, never one of Edison's titles.
# Runs on the server:  type live351.py | ssh truenas sudo -n python3 -u - <step> <tmdbId>
# steps: guard   anyone playing? (Jellyfin sessions + the app's own streams in the last 2 min); exits 3 when so
#        fetch   request the film and time it until it is ready
#        save    save Original and Standard like a browser: pieces, codecs, stop, fresh stream, delete
#        tv      the TV app's whole-file Original
#        speed   how fast a whole save goes (45 s each): every size like a browser, 4 and 6 pieces at a time, and the TV app's whole file
#        hold    row removal while a save is open must wait; ends the save after
#        undo    row removal, Play 5 s later: the file must still be there after 45 s
#        remove  timed title-page removal, then what is left behind (run on the old AND the new version for before / after)
import json, os, sys, time, subprocess, urllib.request, urllib.error, urllib.parse
B = os.environ.get('BASE', 'http://127.0.0.1:8473')
FAKE = 'BASE' in os.environ
step, TM = sys.argv[1], int(sys.argv[2])
TID = os.environ.get('TID', 'tmdb-movie-%d' % TM)
fails = []
def say(*a): print(time.strftime('%H:%M:%S'), *a); sys.stdout.flush()
def check(ok, what):
    say('PASS' if ok else 'FAIL', what)
    if not ok: fails.append(what)
def req(path, body=None, method=None, timeout=180, raw=False, headers=None):
    h = dict(headers or {})
    if body is not None: h['content-type'] = 'application/json'
    if SID: h['x-evsiu-session'] = SID
    url = path if path.startswith('http') else B + path
    r = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method or ('POST' if body is not None else 'GET'))
    with urllib.request.urlopen(r, timeout=timeout) as f:
        t = f.read(); return t if raw else (json.loads(t) if t else None)
def code(*a, **k):
    try: req(*a, **k); return 200
    except urllib.error.HTTPError as e: return e.code
SID = None
admin = [p for p in req('/api/profiles') if p['isAdmin']][0]
SID = req('/api/login', dict({'profileId': admin['id']}, **({'pin': os.environ['PIN']} if 'PIN' in os.environ else {})))['session']
JS = r'''const [u,p]=process.argv.slice(1),e=process.env;const base={radarr:e.RADARR_URL,jf:e.JELLYFIN_URL}[u];
const h=u==='jf'?{Authorization:`MediaBrowser Token="${e.JELLYFIN_API_KEY}"`}:{'X-Api-Key':e.RADARR_API_KEY};
fetch(base.replace(/\/$/,'')+p,{headers:h}).then(r=>r.text()).then(t=>process.stdout.write(t||'null')).catch(x=>{console.error(String(x));process.exit(1)})'''
def up(u, p):
    o = subprocess.run(['docker', 'exec', 'evsiu-cinema', 'node', '-e', JS, u, p], capture_output=True, text=True, timeout=60)
    if o.returncode: raise RuntimeError(o.stderr[:300])
    return json.loads(o.stdout)
def has_file():
    if FAKE: return None
    m = up('radarr', '/api/v3/movie?tmdbId=%d' % TM)
    return bool(m and m[0].get('hasFile'))
FILM = None
def transcodes():
    """ffmpeg processes reading this film (a throwaway one: nobody else plays it)"""
    global FILM
    if FAKE: return None
    if FILM is None: FILM = os.path.basename(up('radarr', '/api/v3/movie?tmdbId=%d' % TM)[0]['path'].rstrip('/'))
    o = subprocess.run(['ps', 'axww', '-o', 'args'], capture_output=True, text=True, timeout=20).stdout
    return sum(1 for x in o.splitlines() if 'ffmpeg' in x and FILM in x)
VID = {'h264': True, 'hevc': True, 'hevcMain10': True, 'av1': True, 'vp9': True, 'maxWidth': 3840, 'h264Level': 52, 'hevcLevel': 153}
CAPS = {'cls': 'desktop', 'video': VID, 'hdr': {'hdr10': True, 'hlg': True, 'hdr10plus': False, 'dv': False, 'dvRequiresFallback': True},
        'audio': {'aac': True, 'opus': True, 'flac': True, 'maxChannels': 6}, 'passthrough': False, 'nativeHls': False, 'containers': ['mp4', 'm4v', 'webm']}
TV = {'cls': 'androidtv', 'video': VID, 'hdr': {'hdr10': True, 'hdr10plus': True, 'hlg': True, 'dv': True, 'dvRequiresFallback': False, 'baseLayer': True},
      'audio': {'aac': True, 'opus': True, 'flac': True, 'ac3': True, 'eac3': True, 'eac3Atmos': True, 'truehd': True, 'dts': True, 'dtsHd': True, 'lpcm': True, 'maxChannels': 8},
      'passthrough': True, 'losslessBitstream': True, 'nativeHls': False, 'containers': ['mkv', 'mp4', 'm4v', 'webm']}
def create(q, caps=CAPS, whole=False):
    t = time.time()
    b = {'titleId': TID, 'quality': q, 'deviceId': 'live351-' + q, 'deviceName': 'PR 351 check', 'kind': 'movie', 'caps': caps, 'clientClass': caps['cls']}
    if whole: b['wholeFile'] = True
    r = req('/api/downloads', b); s = r['session']
    say(q, 'started in %.1f s' % (time.time() - t), s['protocol'], '|', s.get('quality'), '| fileBytes', s.get('fileBytes'))
    return r['download']['id'], s
def lines(t): return [x.strip() for x in t.decode().splitlines() if x.strip()]
def playlist(url):
    url = urllib.parse.urljoin(B, url); l = lines(req(url, raw=True))
    v = [i for i, x in enumerate(l) if x.startswith('#EXT-X-STREAM-INF')]
    if v:
        say('  master:', len(v), 'version(s);', l[v[0]][:220]); url = urllib.parse.urljoin(url, l[v[0] + 1]); l = lines(req(url, raw=True))
    return url, l
def pieces(url, n=6):
    url, l = playlist(url)
    segs = [urllib.parse.urljoin(url, x) for x in l if not x.startswith('#')]
    init = [x.split('URI="')[1].split('"')[0] for x in l if x.startswith('#EXT-X-MAP')]
    if init: req(urllib.parse.urljoin(url, init[0]), raw=True)
    got = 0; t = time.time(); ms = []
    for x in segs[:n]:
        a = time.time(); got += len(req(x, raw=True)); ms.append(round((time.time() - a) * 1000))
    say('  %d pieces listed, %d read: %.1f MB in %.1f s, each %s ms' % (len(segs), len(ms), got / 1e6, time.time() - t, ms))
    return segs, got
def drop(i): return code('/api/downloads/' + i, method='DELETE')
def mine(): return [d for d in req('/api/downloads')['downloads'] if d['deviceId'].startswith('live351-') and d['state'] in ('issued', 'ready')]
def cleanup():
    for d in mine(): drop(d['id'])
MARK = '/tmp/live351-%d' % TM
# nothing below may touch a film this script did not fetch itself
if step not in ('guard', 'fetch') and not FAKE and not os.path.exists(MARK): sys.exit('STOP: run fetch first (this film was not fetched by this check)')
if step == 'guard':
    n = 0
    if not FAKE:
        for s in up('jf', '/Sessions?ActiveWithinSeconds=600'):
            if s.get('NowPlayingItem'): n += 1; say('playing:', s.get('DeviceName'))
        o = subprocess.run("docker logs --since 120s evsiu-cinema 2>&1 | grep -cE '/api/(stream|livehls)/'", shell=True, capture_output=True, text=True)
        k = int(o.stdout.strip() or 0); n += k > 0; say('app stream requests in 2 min:', k)
    say('BUSY' if n else 'IDLE'); sys.exit(3 if n else 0)
elif step == 'fetch':
    if has_file() or (not FAKE and up('radarr', '/api/v3/movie?tmdbId=%d' % TM)): sys.exit('STOP: this film is already on the server, so it may be his. Pick another one.')
    open(MARK, 'w').write(str(time.time()))
    t = time.time(); say('request', req('/api/request', {'titleId': TID}))
    while time.time() - t < 600:
        a = req('/api/status/' + TID); a = a.get('availability', a); s = a.get('state') if isinstance(a, dict) else a
        if s in ('ready', 'available'): break
        time.sleep(3)
    say('state', s, 'after %.1f s' % (time.time() - t)); check(s in ('ready', 'available'), 'the test film is ready')
elif step == 'save':
    try:
        for q in ('original', 'standard'):
            i, s = create(q); check(s['protocol'] == 'hls', q + ': comes in pieces')
            if s['protocol'] != 'hls': drop(i); continue
            say('  picture:', json.dumps(s.get('qualityPath'))[:400])
            segs, got = pieces(s['url']); check(got > 0, q + ': pieces read')
            say('  ffmpeg running for this film while it is read:', transcodes(), '(0 = it was already done)')
            check(code('/api/downloads/%s/stop' % i, {}) == 200, q + ': stop answered'); time.sleep(6)
            check(not transcodes(), q + ': the transcode ended after a pause')
            s2 = req('/api/downloads/%s/session' % i, {'caps': CAPS, 'clientClass': 'desktop'})['session']
            segs2, got2 = pieces(s2['url'], 2); check(len(segs2) == len(segs), q + ': a fresh stream has the same pieces (%d / %d)' % (len(segs), len(segs2)))
            r = req('/api/downloads/%s/position' % i, {'positionSec': 300, 'at': int(time.time() * 1000), 'sentAt': int(time.time() * 1000)})
            check(r['accepted'] and (r['download'].get('resume') or {}).get('positionSec') == 300, q + ': the spot is shared with normal watching')
            check(drop(i) == 200, q + ': deleted'); time.sleep(6); check(not transcodes(), q + ': the transcode ended after a delete')
    finally: cleanup()
elif step == 'tv':
    try:
        i, s = create('original', TV, True); check(s['protocol'] == 'direct', 'TV: Original is the file itself')
        if s['protocol'] == 'direct':
            u = urllib.parse.urljoin(B, s['url']); n = 32 << 20; t = time.time()
            d = req(u, raw=True, headers={'Range': 'bytes=0-%d' % (n - 1)}); say('  read %.0f MB in %.1f s; %d sound, %d subtitle tracks' % (len(d) / 1e6, time.time() - t, len(s['audioTracks']), len(s['subtitleTracks'])))
            check(bool(s.get('fileBytes')), 'TV: the size of the file is known')
    finally: cleanup()
elif step == 'speed':
    from concurrent.futures import ThreadPoolExecutor
    import threading
    LIM = float(os.environ.get('SECS', '45'))
    JFC = '' if FAKE else (subprocess.run("docker ps --format '{{.Names}}' | grep -i jellyfin | head -1", shell=True, capture_output=True, text=True).stdout.strip() or 'jellyfin')
    def disk():
        if FAKE: return ''
        o = subprocess.run(['docker', 'exec', JFC, 'sh', '-c', 'for d in /transcode /transcodes /config/transcodes /cache/transcodes; do [ -d $d ] && df -Pm $d | tail -1 && du -sm $d; done; cat /proc/loadavg'], capture_output=True, text=True).stdout
        return ' / '.join(o.split('\n')).strip(' /')
    say('Jellyfin working folder before:', disk())
    try:
        for q, conc in (('original', 4), ('original', 6), ('high', 4), ('standard', 4), ('standard', 6), ('small', 4)):
            try: i, s = create(q)
            except urllib.error.HTTPError as e: say(q, 'refused', e.code, e.read()[:200]); continue
            if s['protocol'] != 'hls': say(q, 'is one file, not pieces: skipped'); drop(i); continue
            t0 = time.time(); url, l = playlist(s['url'])
            segs = [urllib.parse.urljoin(url, x) for x in l if not x.startswith('#')]
            dur = [float(x[8:].split(',')[0]) for x in l if x.startswith('#EXTINF:')]
            init = [x.split('URI="')[1].split('"')[0] for x in l if x.startswith('#EXT-X-MAP')]
            if init: req(urllib.parse.urljoin(url, init[0]), raw=True)
            lock = threading.Lock(); st = {'i': 0, 'b': 0, 'sec': 0.0, 'n': 0, 'first': 0, 'ms': [], 'err': ''}
            def work():
                while time.time() - t0 < LIM and not st['err']:
                    with lock:
                        k = st['i']; st['i'] += 1
                    if k >= len(segs): return
                    a = time.time()
                    try: n = len(req(segs[k], raw=True))
                    except Exception as e: st['err'] = 'piece %d: %s' % (k, e); return
                    with lock:
                        st['b'] += n; st['sec'] += dur[k]; st['n'] += 1; st['ms'].append(time.time() - a)
                        if not st['first']: st['first'] = time.time() - t0
            with ThreadPoolExecutor(conc) as ex: [ex.submit(work) for _ in range(conc)]
            el = time.time() - t0; ms = sorted(st['ms']) or [0]
            say('SPEED %s x%d: %.0f Mb/s, %.1f x real time, %d of %d pieces in %.0f s, first after %.1f s, piece median %.2f s, slowest %.2f s %s' % (q, conc, st['b'] * 8 / 1e6 / el, st['sec'] / el, st['n'], len(segs), el, st['first'], ms[len(ms) // 2], ms[-1], st['err']))
            say('  working folder now:', disk())
            drop(i); time.sleep(6)
        i, s = create('original', TV, True)
        if s['protocol'] == 'direct':
            u = urllib.parse.urljoin(B, s['url']); t = time.time(); got = 0
            r = urllib.request.urlopen(urllib.request.Request(u, headers={'x-evsiu-session': SID}), timeout=60)
            while time.time() - t < LIM:
                b = r.read(1 << 20)
                if not b: break
                got += len(b)
            r.close(); el = time.time() - t
            say('SPEED TV whole file: %.0f Mb/s (%.0f MB in %.0f s of %.0f MB)' % (got * 8 / 1e6 / el, got / 1e6, el, (s.get('fileBytes') or 0) / 1e6))
        drop(i)
    finally: cleanup()
elif step in ('hold', 'undo'):
    p = req('/api/play/' + TID, {'caps': CAPS})
    base = {k: p.get(k) for k in ('itemId', 'mediaSourceId', 'playSessionId', 'durationSec')}
    def report(ev, pos): now = int(time.time() * 1000); req('/api/playback/report', dict(base, event=ev, positionSec=pos, at=now, sentAt=now))
    for ev, pos in (('start', 0), ('progress', 95), ('stop', 95)): report(ev, pos); time.sleep(1)
    time.sleep(3)
    if step == 'hold':
        i, s = create('standard')
        if s['protocol'] == 'hls': pieces(s['url'], 2)
    t = time.time(); say('row remove answered', code('/api/continue/' + TID, method='DELETE'), 'in %.2f s' % (time.time() - t))
    if step == 'undo':
        time.sleep(5); p = req('/api/play/' + TID, {'caps': CAPS}); base.update({k: p.get(k) for k in base}); report('start', 95); say('Play again: ok')
    time.sleep(45); check(has_file() is not False, step + ': the file is still there 45 s after the removal')
    if step == 'hold': cleanup()
    else: report('stop', 96)
elif step == 'remove':
    t = time.time(); r = req('/api/admin/janitor/remove', {'titleId': TID}, timeout=300); say('REMOVED in %.2f s' % (time.time() - t), json.dumps(r)[:400])
    time.sleep(5); check(not has_file(), 'Radarr no longer has the file')
    code('/api/continue/' + TID, method='DELETE'); time.sleep(3)  # hold/undo report a spot on the admin profile: take it out of Continue Watching again
    check(TID not in [i['title']['id'] for r in req('/api/home')['rows'] if r['id'] in ('upnext', 'recent') for i in r['items']], 'gone from Continue Watching')
    if not FAKE and not has_file(): os.remove(MARK)
    if not FAKE: check(not [x for x in up('radarr', '/api/v3/exclusions') if x.get('tmdbId') == TM], 'no import exclusion left')
else: sys.exit('unknown step')
say('ALL GOOD' if not fails else 'FAILED: ' + '; '.join(fails)); sys.exit(1 if fails else 0)

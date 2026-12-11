# Read-only: which christmas-theme word reaches "You Can See Everything", and its own data (title page JSON keys, cast, tags)
import json, sys, urllib.request, urllib.parse
B = 'http://127.0.0.1:8473'
def req(path, body=None, sid=None):
    h = {'content-type': 'application/json'}
    if sid: h['x-evsiu-session'] = sid
    r = urllib.request.Request(B + path, data=json.dumps(body).encode() if body is not None else None, headers=h, method='POST' if body is not None else 'GET')
    with urllib.request.urlopen(r, timeout=120) as f: return json.loads(f.read())
sid = req('/api/login', {'profileId': [p for p in req('/api/profiles') if p['isAdmin']][0]['id']})['session']
W = ['santa claus', 'nativity', 'yuletide', 'saint nicholas', 'father christmas', 'christmas eve', 'santa', 'elf', 'reindeer', 'mistletoe', 'sleigh', 'north pole', 'winter holiday', 'gingerbread', 'ornament', 'scrooge', 'grinch', 'rudolph', 'noel', 'xmas', 'moon', 'vampire']
for w in W:
    r = req('/api/search/page?' + urllib.parse.urlencode({'q': w, 'where': 'nas', 'pageSize': 20}), sid=sid)
    print(w, '->', [(i['title'], (r.get('why') or {}).get(i['id'])) for i in r['items']])
lib = req('/api/browse?where=nas&sort=az', sid=sid)['items']
for t in lib:
    if t['title'] in ('You Can See Everything', 'Spider-Man: Brand New Day', 'Percy Jackson and the Olympians'):
        d = req('/api/title/%s/%s' % (t['kind'], urllib.parse.quote(t['id'])), sid=sid)
        print('T', t['title'], 'keys', sorted(d.keys()))
        print('  cast', [(c.get('name'), c.get('role') or c.get('character')) for c in (d.get('cast') or [])])
        print('  crew', [(c.get('name'), c.get('role')) for c in (d.get('crew') or [])][:40])
        for k in ('tags', 'keywords', 'studios', 'studio', 'tagline', 'collection', 'genres', 'overview'):
            if k in d: print('  ', k, d[k])

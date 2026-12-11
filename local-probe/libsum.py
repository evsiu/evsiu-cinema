# Summarises lib1.jsonl compactly: library titles, then per query only rows with library hits.
# Line: q | nas: Title[why,..]; ... | all-only: titles in the Everywhere library section but not in where=nas | nas-only: the reverse
import json, sys
f = open(sys.argv[1], encoding='utf-8')
lib = json.loads(f.readline())['library']
print('LIB', len(lib))
for t in lib: print('L', t['title'], t.get('year'), t['kind'][0], '|', ', '.join((t.get('cast') or [])[:6]))
def ab(w): return ''.join(x[0] if x != 'orig' else 'O' for x in (w or []))
for line in f:
    r = json.loads(line)
    a = r.get('all') or {}; n = r.get('nas') or {}
    ni = n.get('items') or []; ai = a.get('items') or []
    if not ni and not ai: continue
    nt = [x[0] for x in ni]; at = [x[0] for x in ai]
    s = r['q'] + ' | ' + '; '.join('%s[%s]' % (x[0], ab(x[2])) for x in ni)
    ao = [x for x in at if x not in nt]; no = [x for x in nt if x not in at]
    if ao: s += ' | all-only: ' + '; '.join(ao)
    if no and len(nt) < 40: s += ' | nas-only: ' + '; '.join(no)
    print(s)

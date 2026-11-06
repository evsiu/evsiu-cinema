# expands :is(a, b) selector sugar into plain selector lists (Chromium 85 has no :is/:where; a rule using them is dropped whole)
import re, sys
src = open('scripts/appletv.src.css').read()
def split_top(s, sep=','):
    out, depth, cur = [], 0, ''
    for ch in s:
        if ch in '([': depth += 1
        if ch in ')]': depth -= 1
        if ch == sep and depth == 0: out.append(cur); cur = ''
        else: cur += ch
    out.append(cur); return [x.strip() for x in out if x.strip()]
NS_CTX = ['.page:not(.sx2)', '.vp', '.prepare', '.profiles-page', '.modal', '.tmenu']
def expand_ns(sels):
    out = []
    for s in sels:
        if '.ns' in s.split():
            for c in NS_CTX: out.append(s.replace('.ns', c, 1))
        else: out.append(s)
    return out
def expand_sel(sel):
    i = sel.find(':is(')
    if i < 0: return [sel]
    j, depth = i + 4, 1
    while depth:
        if sel[j] == '(': depth += 1
        elif sel[j] == ')': depth -= 1
        j += 1
    inner = sel[i+4:j-1]; pre = sel[:i]; post = sel[j:]
    res = []
    for alt in split_top(inner):
        res += expand_sel(pre + alt + post)
    return res
out, pos = '', 0
# walk rules: find selector preludes (text before '{') outside comments/declarations
tokens = re.split(r'(/\*.*?\*/)', src, flags=re.S)
res = ''
for t in tokens:
    if t.startswith('/*'): res += t; continue
    # process "prelude {" occurrences
    def fix(m):
        pre = m.group(1)
        if (':is(' not in pre and '.ns ' not in pre) or pre.strip().startswith('@'): return m.group(0)
        sels = []
        for s in split_top(pre): sels += expand_sel(s)
        sels = expand_ns(sels)
        return ',\n'.join(sels) + ' {'
    res += re.sub(r'((?:^|(?<=[;}{]))\s*[^;{}@][^{};]*?)\s*\{', lambda m: fix(m) if True else m.group(0), t)
if ':is(' in re.sub(r'/\*.*?\*/', '', res, flags=re.S): print('WARNING :is remains'); 
open('web/src/styles/appletv.css', 'w').write(res)
print('ok', res.count('{'))

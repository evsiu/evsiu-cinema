// Read-only: collects the 96 px art the app's colour rule reads, for a varied set of real titles + live channel logos.
// node scripts/colour-audit/collect.mjs   -> local/colour/art/* + local/colour/manifest.json   (BASE=http://host:8473 overrides NAS_IP)
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
const ip = existsSync('local/network.env') ? /NAS_IP=([0-9.]+)/.exec(readFileSync('local/network.env', 'utf8'))?.[1] : undefined;
const BASE = process.env.BASE || `http://${ip}:8473`;
const out = 'local/colour/art';
mkdirSync(out, { recursive: true });
const j = async (p, body, sess) => {
  const h = { accept: 'application/json' };
  if (sess) h['x-evsiu-session'] = sess;
  if (body) h['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${p} ${r.status}`);
  return r.json();
};
const profiles = await j('/api/profiles');
const plist = Array.isArray(profiles) ? profiles : profiles.profiles;
const { session } = await j('/api/login', { profileId: process.env.PROFILE || plist[0].id });
const seen = new Map();
const walk = (v, name, field) => {
  if (!v || typeof v !== 'object') return;
  if (Array.isArray(v)) return v.forEach((x) => walk(x, name, field));
  const nm = typeof v.title === 'string' ? v.title : typeof v.name === 'string' ? v.name : name;
  if (v.kind === 'url' && typeof v.url === 'string' && v.url.includes('/api/img?')) {
    const role = /logo/i.test(field) ? 'logo' : /poster/i.test(field) ? 'poster' : /backdrop|hero|art/i.test(field) ? 'backdrop' : field;
    if (['logo', 'poster', 'backdrop'].includes(role) && !seen.has(v.url)) seen.set(v.url, { url: v.url, role, name: nm });
    return;
  }
  for (const [k, x] of Object.entries(v)) walk(x, nm, k);
};
const pages = ['/api/home', '/api/home/movie', '/api/home/show', '/api/live', '/api/mylist'];
for (const s of ['popular', 'rating', 'new']) for (const kind of ['movie', 'show']) for (const page of [1, 2, 3]) pages.push(`/api/browse?kind=${kind}&sort=${s}&page=${page}`);
for (const q of ['noir', 'black and white', 'anime', 'horror', 'christmas', 'documentary', 'western', 'pixar', 'kdrama', 'war']) pages.push(`/api/search?q=${encodeURIComponent(q)}`);
for (const p of pages) {
  try { walk(await j(p, null, session), '', ''); } catch (e) { console.log('skip', p, e.message); }
}
const items = [...seen.values()];
console.log('images', items.length);
let i = 0, ok = 0;
const q = [...items];
await Promise.all(Array.from({ length: 6 }, async () => {
  while (q.length) {
    const it = q.shift();
    it.file = `a${String(i++).padStart(4, '0')}.img`;
    try {
      const r = await fetch(`${BASE}${it.url}&w=96`, { headers: { 'x-evsiu-session': session } });
      if (!r.ok) { it.err = r.status; continue; }
      it.type = r.headers.get('content-type');
      writeFileSync(`${out}/${it.file}`, Buffer.from(await r.arrayBuffer()));
      ok++;
    } catch (e) { it.err = String(e); }
  }
}));
writeFileSync('local/colour/manifest.json', JSON.stringify(items.map(({ url, ...x }) => x), null, 1));
console.log('saved', ok);
await j('/api/logout', {}, session).catch(() => {});

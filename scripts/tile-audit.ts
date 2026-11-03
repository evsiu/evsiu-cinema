// Live tile audit. Runs against a RUNNING BFF (never starts one, never spends a paid API: it only reads /api/*).
//
//   EVSIU_URL=http://nas:8080 EVSIU_PROFILE=<profileId> [EVSIU_PIN=1234] npx tsx scripts/tile-audit.ts [--collections a,b] [--limit 40]
//   ... --pages [--only home,movies,shows,services,collections,live,sports] [--images 80] [--no-images]     (npm run audit:tiles:pages)
//       PAGES mode: for every tile page (Home, Movies, Shows, each streaming service / brand page, every curated collection, the Live guide,
//       Sports) it reads the page's API payload, flags tiles whose poster is a placeholder, then fetches every distinct picture through the
//       image proxy (what a tile's <img> requests) and flags any that is not a 200 image/*. Read-only; spends no paid API (the proxy serves
//       TMDB posters from its cache). The in-browser counterpart (rendered tiles, preview policy): `npm run audit:tiles:browser`.
//
// For every curated collection (shared/catalog/collections.ts `titles`), fetches the collection's row and checks that each
// curated title came back as THAT title (same kind, exact normalised title, year within ±1) with a real TMDB poster; then
// checks every other collection / page row for self-consistency (id vs kind, placeholder posters, repeats). Exit code 1 when
// anything is wrong; the report lists each tile with its problems. Offline coverage of the same checks: tests/unit/tile-audit.test.ts.
import { COLLECTIONS, sampleDayInWindow } from '../shared/catalog/collections';
import { auditCurated, auditTiles, type TileTitle } from '../shared/catalog/tile-audit';
import { auditImageResponse, imageRefs, procPictures } from '../shared/catalog/tile-visual-audit';
import { BRANDS } from '../shared/catalog/brands';

const base = (process.env.EVSIU_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const argv = process.argv.slice(2);
const flag = (n: string) => argv[argv.indexOf(n) + 1];
const only = argv.includes('--collections') ? new Set((flag('--collections') ?? '').split(',')) : undefined;
const limit = Number(argv.includes('--limit') ? flag('--limit') : 120);

type Get = <T>(path: string) => Promise<T>;

/** every tile page's payload -> placeholder posters + every distinct picture fetched through the proxy */
async function pagesMode(get: Get): Promise<void> {
  const only = argv.includes('--only') ? new Set((flag('--only') ?? '').split(',')) : undefined;
  const maxImages = Number(argv.includes('--images') ? flag('--images') : 80);
  const fetchImages = !argv.includes('--no-images');
  const pages: { name: string; group: string; path: string }[] = [
    { name: 'home', group: 'home', path: '/api/home' },
    { name: 'movies', group: 'movies', path: '/api/home/movie' },
    { name: 'shows', group: 'shows', path: '/api/home/show' },
    ...[...new Set(BRANDS.map((b) => b.service).filter((x): x is NonNullable<typeof x> => !!x))].map((id) => ({ name: `service ${id}`, group: 'services', path: `/api/service/${encodeURIComponent(id)}` })),
    ...COLLECTIONS.map((c) => ({ name: `collection ${c.id}`, group: 'collections', path: `/api/collections/${encodeURIComponent(c.id)}?limit=60${c.window ? `&date=${sampleDayInWindow(c, new Date().getFullYear())}` : ''}` })),
    { name: 'live guide', group: 'live', path: '/api/live?hours=3' },
    { name: 'sports', group: 'sports', path: '/api/sports' },
  ].filter((p) => !only || only.has(p.group));
  let bad = 0;
  let pictures = 0;
  const checked = new Map<string, string | null>();
  for (const p of pages) {
    const problems: string[] = [];
    try {
      const json = await get<unknown>(p.path);
      for (const at of procPictures(json)) problems.push(`placeholder poster at ${at}`);
      const refs = imageRefs(json);
      const urls = [...new Map(refs.map((r) => [r.url, r.path])).entries()].slice(0, maxImages);
      pictures += urls.length;
      if (fetchImages) {
        for (const [url, at] of urls) {
          if (!checked.has(url)) {
            try {
              const r = await fetch(url.startsWith('http') ? url : `${base}${url}`);
              const buf = await r.arrayBuffer();
              checked.set(url, auditImageResponse(r.status, r.headers.get('content-type'), buf.byteLength));
            } catch (e) {
              checked.set(url, `fetch failed: ${(e as Error).message}`);
            }
          }
          const why = checked.get(url);
          if (why) problems.push(`${at}: ${why} (${url.slice(0, 90)})`);
        }
      }
      console.log(`${problems.length ? 'FAIL' : 'ok  '} ${p.name}: ${refs.length} pictures${problems.length ? `, ${problems.length} problem${problems.length === 1 ? '' : 's'}` : ''}`);
    } catch (e) {
      problems.push((e as Error).message);
      console.log(`FAIL ${p.name}: ${(e as Error).message}`);
    }
    for (const x of problems.slice(0, 12)) console.log(`     ${x}`);
    if (problems.length > 12) console.log(`     ... ${problems.length - 12} more`);
    bad += problems.length;
  }
  console.log(`\n${pages.length} pages, ${pictures} pictures${fetchImages ? ' fetched' : ''}, ${bad} problem${bad === 1 ? '' : 's'}`);
  process.exit(bad ? 1 : 0);
}

async function main(): Promise<void> {
  const profileId = process.env.EVSIU_PROFILE;
  if (!profileId) throw new Error('set EVSIU_PROFILE (a profile id from /api/profiles) and, if it has one, EVSIU_PIN');
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId, pin: process.env.EVSIU_PIN }) });
  if (!login.ok) throw new Error(`login failed: ${login.status}`);
  const session = ((await login.json()) as { session: string }).session;
  const get = async <T>(path: string): Promise<T> => {
    // the BFF rate-limits (429 + Retry-After): wait and retry instead of failing the rest of the run
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(`${base}${path}`, { headers: { 'x-evsiu-session': session } });
      if (r.status === 429 && attempt < 6) {
        const wait = Number(r.headers.get('retry-after'));
        await new Promise((ok) => setTimeout(ok, (Number.isFinite(wait) && wait > 0 ? Math.min(wait, 60) : 5) * 1000));
        continue;
      }
      if (!r.ok) throw new Error(`${path}: ${r.status}`);
      await new Promise((ok) => setTimeout(ok, 100));
      return (await r.json()) as T;
    }
  };
  if (argv.includes('--pages')) return pagesMode(get);
  let bad = 0;
  let tiles = 0;
  for (const c of COLLECTIONS) {
    if (only && !only.has(c.id)) continue;
    try {
      const res = await get<{ row: { items: { title: TileTitle }[] } | null }>(`/api/collections/${encodeURIComponent(c.id)}?limit=${limit}${c.window ? `&date=${sampleDayInWindow(c, new Date().getFullYear())}` : ''}`);
      const ts = (res.row?.items ?? []).map((i) => i.title);
      tiles += ts.length;
      const own = auditTiles(ts);
      const cur = c.source.titles ? auditCurated(c.source.titles, ts) : { missing: [], wrong: [] };
      const n = own.length + cur.wrong.length + cur.missing.length;
      if (!n) continue;
      bad += n;
      console.log(`\n${c.id} (${ts.length} tiles)`);
      for (const f of [...own, ...cur.wrong]) console.log(`  #${f.index} ${f.title} [${f.id}]: ${f.problems.join('; ')}`);
      if (cur.missing.length) console.log(`  not found: ${cur.missing.join(', ')}`);
    } catch (e) {
      bad++;
      console.log(`\n${c.id}: ${(e as Error).message}`);
    }
  }
  console.log(`\n${tiles} tiles audited, ${bad} problem${bad === 1 ? '' : 's'}`);
  process.exit(bad ? 1 : 0);
}
void main().catch((e) => {
  console.error((e as Error).message);
  process.exit(2);
});

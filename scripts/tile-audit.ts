// Live tile audit. Runs against a RUNNING BFF (never starts one, never spends a paid API: it only reads /api/*).
//
//   EVSIU_URL=http://nas:8080 EVSIU_PROFILE=<profileId> [EVSIU_PIN=1234] npx tsx scripts/tile-audit.ts [--collections a,b] [--limit 40]
//
// For every curated collection (shared/catalog/collections.ts `titles`), fetches the collection's row and checks that each
// curated title came back as THAT title (same kind, exact normalised title, year within ±1) with a real TMDB poster; then
// checks every other collection / page row for self-consistency (id vs kind, placeholder posters, repeats). Exit code 1 when
// anything is wrong; the report lists each tile with its problems. Offline coverage of the same checks: tests/unit/tile-audit.test.ts.
import { COLLECTIONS, sampleDayInWindow } from '../shared/catalog/collections';
import { auditCurated, auditTiles, type TileTitle } from '../shared/catalog/tile-audit';

const base = (process.env.EVSIU_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const argv = process.argv.slice(2);
const flag = (n: string) => argv[argv.indexOf(n) + 1];
const only = argv.includes('--collections') ? new Set((flag('--collections') ?? '').split(',')) : undefined;
const limit = Number(argv.includes('--limit') ? flag('--limit') : 120);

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

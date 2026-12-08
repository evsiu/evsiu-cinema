// Cold tune-in through the REAL BFF (buildApp + IptvOrg wired like production) against a fake HLS origin with a realistic round-trip time.
// Measures, for a channel the relay has never seen (no codec check cached, no history), the time of each step the player waits for:
//   POST /api/play  ->  GET master  ->  GET start rendition playlist  ->  GET first segment   (+ `hop` ms between steps: the browser)
// and the number of requests the origin received. Run it in two checkouts to compare:
//   npx tsx scripts/live-relay-bench.ts [--rtt 150] [--runs 5] [--hop 60] [--seg-kb 3000]
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../server/src/app';
import { loadConfig } from '../server/src/config';
import { IptvOrg } from '../server/src/live/iptvorg';
import { IDS, CHANNEL_IDS } from '../tests/fixtures/jellyfin';
import { startFakes } from '../tests/contract/fakes';
import { startFakeHlsOrigin } from '../tests/helpers/fake-hls-origin';

process.env.NODE_ENV = 'test';
const arg = (n: string, d: number) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const RTT = arg('rtt', 150);
const RUNS = arg('runs', 5);
const HOP = arg('hop', 60);
const SEG_KB = arg('seg-kb', 3000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const fakes = await startFakes();
const origin = await startFakeHlsOrigin({});
const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'k', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 's', CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-relaybench-')), WEB_DIR: '/nonexistent' });
const realFetch = fetch;
const fetchImpl = ((input: unknown, init?: RequestInit) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
  const m = /^http:\/\/([a-z0-9]+)\.origin\.test(\/.*)?$/.exec(u);
  if (!m) return realFetch(input as never, init);
  return realFetch(`${origin.url}/${m[1]}${m[2] ?? ''}`, init).then((r) => (Object.defineProperty(r, 'url', { value: u }), r));
}) as typeof fetch;
const { app, catalog } = (await buildApp(cfg, { fetchImpl })) as { app: Awaited<ReturnType<typeof buildApp>>['app']; catalog: NonNullable<Awaited<ReturnType<typeof buildApp>>['catalog']> };
await app.ready();
// wired like app.ts does it for IPTV_ORG=on
const icfg = { enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], probe: false };
const org = new IptvOrg(icfg as never, mkdtempSync(join(tmpdir(), 'evsiu-relaybench-org-')), 'k', fetchImpl, undefined, undefined, fetchImpl);
(app as unknown as { iptvOrg?: IptvOrg }).iptvOrg = org;
catalog.liveDirect = (name) => org.urlFor(name);
catalog.liveAvc = (name, budgetMs) => (org.avcUrlFor as (n: string, b?: number) => Promise<string | undefined>)(name, budgetMs);
catalog.liveAlts = (name) => org.altsFor(name);
const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
const H = { 'x-evsiu-session': sid };

const rows: { play: number; master: number; variant: number; seg: number; total: number; hits: number }[] = [];
for (let i = 0; i < RUNS; i++) {
  const ch = `bench${i}x${Date.now() % 100000}`;
  origin.set(ch, { ladder: [800_000, 2_000_000, 4_500_000], segDur: 6, windowSegs: 6, segBytes: SEG_KB * 1000, latencyMs: RTT });
  (org as unknown as { m3u: string }).m3u = `#EXTM3U\n#EXTINF:-1 tvg-id="a" tvg-name="Desert 3" group-title="News",Desert 3\nhttp://${ch}.origin.test/master.m3u8\n`;
  (catalog as unknown as { activeStreams: Map<string, unknown> }).activeStreams.clear();
  origin.hits.length = 0;
  const t0 = Date.now();
  const play = await app.inject({ method: 'POST', url: `/api/play/jf-${CHANNEL_IDS.desert3}`, headers: H, payload: {} });
  const tPlay = Date.now() - t0;
  const url = (play.json() as { url: string }).url;
  await sleep(HOP);
  const t1 = Date.now();
  const master = await app.inject({ method: 'GET', url, headers: H });
  const tMaster = Date.now() - t1;
  const links = master.body.split('\n').filter((l) => l && !l.startsWith('#'));
  await sleep(HOP);
  const t2 = Date.now();
  const variant = await app.inject({ method: 'GET', url: links[links.length - 1]! });
  const tVariant = Date.now() - t2;
  const segs = variant.body.split('\n').filter((l) => l && !l.startsWith('#'));
  await sleep(HOP);
  const t3 = Date.now();
  await app.inject({ method: 'GET', url: segs[segs.length - 5]! });
  const tSeg = Date.now() - t3;
  rows.push({ play: tPlay, master: tMaster, variant: tVariant, seg: tSeg, total: tPlay + HOP + tMaster + HOP + tVariant + HOP + tSeg, hits: origin.hits.length });
  await sleep(300);
}
const col = (k: keyof (typeof rows)[0]) => med(rows.map((r) => r[k]));
console.log(`cold tune-in, origin RTT ${RTT} ms, ${SEG_KB} kB segment, ${HOP} ms browser hop, ${RUNS} runs (median ms)`);
console.log(`play ${col('play')} | master ${col('master')} | variant ${col('variant')} | first segment ${col('seg')} | TOTAL ${col('total')} | origin requests ${col('hits')}`);
await app.close();
await origin.close();
await fakes.close();
process.exit(0);

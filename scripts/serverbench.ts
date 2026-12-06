// Server-speed bench: the real BFF (MODE=live) against the contract fakes with realistic injected upstream latency
// (Jellyfin 15–40 ms, Seerr 60–250 ms, TMDB-through-Seerr 150–600 ms, TMDB image CDN 40–120 ms; seeded, so runs are
// reproducible). Each "boot" is a fresh BFF with empty caches; per endpoint it records the first (cold) request and
// the median / p95 of the warm repeats, plus how many upstream calls the cold request made.
//   npx tsx scripts/serverbench.ts [--root <dir with server/src>] [--boots 3] [--warm 15] [--label after] [--out bench-results/server.json]
// --root lets the same harness time an older copy of server/ (the "before" column of BENCHMARKS.md).
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { startFakes, type Call } from '../tests/contract/fakes';
import { IDS } from '../tests/fixtures/jellyfin';

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
// production behaviour (tests turn these off): Home built right after sign-in, catalog warmed at startup
process.env.HOME_PRECOMPUTE ??= 'on';
process.env.CATALOG_WARM_MIN ??= '30';
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = resolve(arg('--root', repo));
const BOOTS = Number(arg('--boots', '3'));
const WARM = Number(arg('--warm', '15'));
const label = arg('--label', root === repo ? 'after' : 'before');
const out = arg('--out', join(repo, 'bench-results', `server-${label.replace(/\W+/g, '-')}.json`));
const only = arg('--only', '');

const { buildApp } = (await import(pathToFileURL(join(root, 'server/src/app.ts')).href)) as typeof import('../server/src/app');
const { loadConfig } = (await import(pathToFileURL(join(root, 'server/src/config.ts')).href)) as typeof import('../server/src/config');

const LAT = { jellyfin: [15, 40] as [number, number], seerr: [60, 250] as [number, number], tmdb: [150, 600] as [number, number], images: [40, 120] as [number, number] };
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p + 0.5))] : NaN);
const r1 = (x: number) => Math.round(x * 10) / 10;

type Sample = { cold: number[]; warm: number[]; coldCalls: number[]; bytes: number[]; status: number[]; partial: number };
const results = new Map<string, Sample>();
const rec = (name: string) => {
  let s = results.get(name);
  if (!s) results.set(name, (s = { cold: [], warm: [], coldCalls: [], bytes: [], status: [], partial: 0 }));
  return s;
};

const remote = mkdtempSync(join(tmpdir(), 'evsiu-sb-remote-'));
const remoteFile = join(remote, 'reel.webm');
copyFileSync(join(repo, 'web/src/assets/media/reel.webm'), remoteFile);
process.env.WARM_ROOTS = remote;
const media = readFileSync(remoteFile);

async function boot(dirs?: { cache: string }, extraEnv: Record<string, string> = {}, fakeOpts: Parameters<typeof startFakes>[0] = {}) {
  const fakes = await startFakes({ realisticImages: true, warmFile: { path: remoteFile, size: statSync(remoteFile).size }, media: { body: media, type: 'video/webm' }, latencyRange: { ...LAT, seed: 7 }, latency: { playbackInfo: 160, stream: 40 }, ...fakeOpts });
  const cache = dirs?.cache ?? mkdtempSync(join(tmpdir(), 'evsiu-sb-'));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cache, WEB_DIR: '/nonexistent', APP_VERSION: '9.9.9',
    NETFLIX_TOP10: 'on', NETFLIX_TOP10_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, NETFLIX_TOP10_GLOBAL_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv`,
    HEADSTORE_DIR: join(cache, 'heads'), HEADSTORE_PLAYING_DELAY_SEC: '0', ...extraEnv,
  });
  const { app } = await buildApp(cfg);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  return { fakes, app, base, cache, close: async () => (await app.close(), await fakes.close()) };
}

type Booted = Awaited<ReturnType<typeof boot>>;
const hdr = (sid?: string, extra: Record<string, string> = {}) => ({ 'accept-encoding': 'br, gzip', ...(sid ? { 'x-evsiu-session': sid } : {}), ...extra });

/** one timed request: full body read */
async function time(b: Booted, method: string, path: string, sid?: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ ms: number; status: number; text: string; calls: Call[]; bytes: number; partial: boolean }> {
  const n = b.fakes.calls.length;
  const t0 = performance.now();
  const res = await fetch(b.base + path, { method, headers: { ...hdr(sid, extra), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) }).catch((e: Error) => ({ status: 0, text: async () => e.message, headers: new Headers() }) as unknown as Response);
  const text = await res.text();
  const ms = performance.now() - t0;
  return { ms, status: res.status, text, calls: b.fakes.calls.slice(n), bytes: Number(res.headers.get('content-length') ?? text.length), partial: res.headers.get('x-evsiu-partial') === '1' };
}

async function measure(b: Booted, name: string, method: string, path: string | (() => string), sid?: string, body?: unknown, opts: { warm?: number; settle?: number } = {}) {
  if (only && !name.includes(only)) return '';
  const s = rec(name);
  const p = () => (typeof path === 'string' ? path : path());
  const c = await time(b, method, p(), sid, body);
  s.cold.push(c.ms);
  s.coldCalls.push(c.calls.length);
  s.status.push(c.status);
  s.bytes.push(c.bytes);
  if (c.partial) s.partial++;
  if (opts.settle) await new Promise((r) => setTimeout(r, opts.settle));
  for (let i = 0; i < (opts.warm ?? WARM); i++) s.warm.push((await time(b, method, p(), sid, body)).ms);
  return c.text;
}

/** time to first body byte of a GET (stream proxy) */
async function firstByte(b: Booted, path: string, range = 'bytes=0-'): Promise<{ ms: number; status: number; head?: string | null }> {
  const ac = new AbortController();
  const t0 = performance.now();
  const res = await fetch(b.base + path, { headers: { range }, signal: ac.signal });
  const reader = res.body!.getReader();
  await reader.read();
  const ms = performance.now() - t0;
  ac.abort();
  await reader.cancel().catch(() => undefined);
  return { ms, status: res.status, head: res.headers.get('x-evsiu-head') };
}

const imgUrls = (json: string, n: number) => [...new Set([...json.matchAll(/"url":"(\/api\/img\?src=[^"]+)"/g)].map((m) => m[1].replace(/\\u0026/g, '&')))].slice(0, n);

for (let i = 0; i < BOOTS; i++) {
  const b = await boot();
  await measure(b, 'GET /api/profiles', 'GET', '/api/profiles');
  const login = await time(b, 'POST', '/api/login', undefined, { profileId: IDS.edison, pin: '1234' });
  rec('POST /api/login').cold.push(login.ms);
  rec('POST /api/login').coldCalls.push(login.calls.length);
  const sid = (JSON.parse(login.text) as { session: string }).session;
  for (let k = 0; k < 5; k++) rec('POST /api/login').warm.push((await time(b, 'POST', '/api/login', undefined, { profileId: IDS.edison, pin: '1234' })).ms);
  const home = await measure(b, 'GET /api/home', 'GET', '/api/home', sid);
  // 304 revalidation of an unchanged home
  const h1 = await fetch(b.base + '/api/home', { headers: hdr(sid) });
  const etag = h1.headers.get('etag');
  await h1.arrayBuffer();
  if (etag) for (let k = 0; k < WARM; k++) {
    const t0 = performance.now();
    const r = await fetch(b.base + '/api/home', { headers: hdr(sid, { 'if-none-match': etag }) });
    await r.arrayBuffer();
    const s = rec('GET /api/home (If-None-Match)');
    (k === 0 ? s.cold : s.warm).push(performance.now() - t0);
    s.status.push(r.status);
  }
  await measure(b, 'GET /api/home/movie', 'GET', '/api/home/movie', sid);
  await measure(b, 'GET /api/home/show', 'GET', '/api/home/show', sid);
  await measure(b, 'GET /api/service/netflix', 'GET', '/api/service/netflix', sid);
  await measure(b, 'GET /api/service/max', 'GET', '/api/service/max', sid);
  await measure(b, 'GET /api/browse p1', 'GET', '/api/browse?kind=all&sort=popular&page=1', sid);
  await measure(b, 'GET /api/browse p2', 'GET', '/api/browse?kind=all&sort=popular&page=2', sid);
  await measure(b, 'GET /api/title (tmdb movie)', 'GET', '/api/title/movie/tmdb-movie-900001', sid);
  await measure(b, 'GET /api/title (tmdb show)', 'GET', '/api/title/show/tmdb-tv-900101', sid);
  await measure(b, 'GET /api/title (NAS movie)', 'GET', `/api/title/movie/jf-${IDS.meridian}`, sid);
  await measure(b, 'GET /api/person', 'GET', '/api/person/tmdb-p-800004', sid);
  await measure(b, 'GET /api/search', 'GET', '/api/search?q=meridian', sid);
  // playback: /api/play then the stream's first byte (cold upstream; then a head-store hit after a dwell hint)
  let playUrl = '';
  // (the per-profile play budget is a burst of 15: 1 + 5 here, 6 below)
  await measure(b, 'POST /api/play', 'POST', `/api/play/jf-${IDS.meridian}`, sid, { caps: { h264: true, aac: true }, clientClass: 'chromium' }, { warm: 5 });
  for (let k = 0; k < 6; k++) {
    const t0 = performance.now();
    const pr = await time(b, 'POST', `/api/play/jf-${IDS.meridian}`, sid, { caps: { h264: true, aac: true }, clientClass: 'chromium' });
    const ps = JSON.parse(pr.text) as { url: string; playSessionId: string };
    if (!ps.url) {
      process.stderr.write(`play failed: ${pr.status} ${pr.text}\n`);
      break;
    }
    playUrl = ps.url;
    const fb = await firstByte(b, playUrl);
    const s = rec(fb.head ? 'play → stream first byte (head store)' : 'play → stream first byte (upstream)');
    s.warm.push(performance.now() - t0);
    rec('stream first byte').warm.push(fb.ms);
    await time(b, 'POST', '/api/playback/report', sid, { playSessionId: ps.playSessionId, positionSec: 1, event: 'stop', itemId: IDS.meridian });
    if (k === 2) {
      await time(b, 'POST', '/api/hint', sid, { titleId: `jf-${IDS.meridian}` });
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  // images: a fresh boot's first fetch of each URL (upstream + resize + AVIF) vs the cached answer
  for (const u of imgUrls(home, 6)) {
    for (const [fmt, accept] of [['avif', 'image/avif,image/webp,*/*'], ['webp', 'image/webp,*/*']] as const) {
      const path = `${u}&w=342`;
      const s = rec(`GET /api/img (${fmt}, w=342)`);
      const t0 = performance.now();
      const r = await fetch(b.base + path, { headers: { accept } });
      const buf = await r.arrayBuffer();
      if (i > 0) s.cold.push(performance.now() - t0); // boot 0 primes the fake's art generator
      s.bytes.push(buf.byteLength);
      s.status.push(r.status);
      for (let k = 0; k < 3; k++) {
        const t1 = performance.now();
        await (await fetch(b.base + path, { headers: { accept } })).arrayBuffer();
        s.warm.push(performance.now() - t1);
      }
    }
  }
  // kids: certification lookups on first load, then after a restart with the same state/cache dirs
  const kl = await time(b, 'POST', '/api/login', undefined, { profileId: IDS.kids });
  const ksid = (JSON.parse(kl.text) as { session: string }).session;
  const n0 = b.fakes.calls.length;
  await measure(b, 'GET /api/home (kids)', 'GET', '/api/home', ksid);
  const certCalls = (cs: Call[]) => cs.filter((c) => c.server === 'seerr' && c.method === 'GET' && /^\/api\/v1\/(movie|tv)\/\d+$/.test(c.path)).length;
  rec('kids cert lookups (first load)').cold.push(certCalls(b.fakes.calls.slice(n0)));
  // let the kids page complete (a partial first build keeps looking certifications up) before restarting
  for (let k = 0; k < 60; k++) {
    const r = await time(b, 'GET', '/api/home', ksid);
    if (!r.partial) break;
    await new Promise((res) => setTimeout(res, 250));
  }
  await new Promise((r) => setTimeout(r, 300));
  const cache = b.cache;
  await b.close();
  const b2 = await boot({ cache });
  const kl2 = await time(b2, 'POST', '/api/login', undefined, { profileId: IDS.kids });
  const ksid2 = (JSON.parse(kl2.text) as { session: string }).session;
  const n1 = b2.fakes.calls.length;
  const kh = await time(b2, 'GET', '/api/home', ksid2);
  rec('GET /api/home (kids, after restart)').cold.push(kh.ms);
  rec('kids cert lookups (after restart)').cold.push(certCalls(b2.fakes.calls.slice(n1)));
  await b2.close();
  process.stderr.write(`boot ${i + 1}/${BOOTS} done\n`);
}

// a cold Home with nothing warmed (no startup warm, no precompute): bounded by HOME_BUDGET_MS
{
  const prev = [process.env.CATALOG_WARM_MIN, process.env.HOME_PRECOMPUTE];
  process.env.CATALOG_WARM_MIN = '0';
  process.env.HOME_PRECOMPUTE = 'off';
  for (let i = 0; i < BOOTS; i++) {
    const c = await boot();
    const login = await time(c, 'POST', '/api/login', undefined, { profileId: IDS.edison, pin: '1234' });
    const sid = (JSON.parse(login.text) as { session: string }).session;
    const h = await time(c, 'GET', '/api/home', sid);
    const s = rec('GET /api/home (cold, nothing warmed)');
    s.cold.push(h.ms);
    s.coldCalls.push(h.calls.length);
    if (h.partial) s.partial++;
    // the complete page: ask again until it is no longer partial
    const t0 = performance.now();
    for (let k = 0; k < 40; k++) {
      const r = await time(c, 'GET', '/api/home', sid);
      if (!r.partial) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    rec('time until Home complete (cold, nothing warmed)').cold.push(h.ms + performance.now() - t0);
    await c.close();
  }
  [process.env.CATALOG_WARM_MIN, process.env.HOME_PRECOMPUTE] = prev;
}

// robustness: Seerr hangs (every Seerr call waits 8 s) — cold boot, then after a warm home
{
  let hang = false;
  const b = await boot(undefined, {}, { seerrGate: () => (hang ? new Promise((r) => setTimeout(r, 8000)) : undefined) });
  const login = await time(b, 'POST', '/api/login', undefined, { profileId: IDS.edison, pin: '1234' });
  const sid = (JSON.parse(login.text) as { session: string }).session;
  // a complete Home first (the startup warm may still be filling caches)
  for (let k = 0; k < 60; k++) {
    if (!(await time(b, 'GET', '/api/home', sid)).partial) break;
    await new Promise((res) => setTimeout(res, 250));
  }
  await time(b, 'GET', '/api/title/movie/tmdb-movie-900001', sid);
  hang = true;
  // stale caches must not be refreshed inline: force the SWR entries stale is not possible from outside, so this
  // measures the steady state of a slow Seerr after a successful home
  // a play stopped: Home must be rebuilt while Seerr hangs
  await time(b, 'POST', '/api/playback/report', sid, { playSessionId: 'x', positionSec: 1, event: 'stop', itemId: IDS.meridian, mediaSourceId: IDS.meridian });
  const r = await time(b, 'GET', '/api/home', sid);
  rec('GET /api/home (Seerr hanging, warm)').cold.push(r.ms);
  rec('GET /api/home (Seerr hanging, warm)').status.push(r.status);
  const t = await time(b, 'GET', '/api/title/movie/tmdb-movie-900001', sid);
  rec('GET /api/title (Seerr hanging, cached)').cold.push(t.ms);
  await b.close().catch(() => undefined);
  const b2 = await boot(undefined, {}, { seerrGate: () => new Promise((r) => setTimeout(r, 8000)) });
  const l2 = await time(b2, 'POST', '/api/login', undefined, { profileId: IDS.edison, pin: '1234' });
  rec('POST /api/login (Seerr hanging)').cold.push(l2.ms);
  const sid2 = (JSON.parse(l2.text) as { session?: string }).session;
  const r2 = await time(b2, 'GET', '/api/home', sid2);
  rec('GET /api/home (Seerr hanging, cold)').cold.push(r2.ms);
  rec('GET /api/home (Seerr hanging, cold)').status.push(r2.status);
  await b2.close().catch(() => undefined);
}

const table = [...results.entries()].map(([name, s]) => ({
  name,
  coldMs: r1(pct(s.cold, 0.5)),
  coldMaxMs: r1(Math.max(...s.cold, -Infinity)),
  warmP50: r1(pct(s.warm, 0.5)),
  warmP95: r1(pct(s.warm, 0.95)),
  coldUpstreamCalls: s.coldCalls.length ? pct(s.coldCalls, 0.5) : undefined,
  coldPartial: s.partial,
  bytes: s.bytes.length ? pct(s.bytes, 0.5) : undefined,
  status: [...new Set(s.status)],
}));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ label, root, measuredAt: new Date().toISOString(), node: process.version, boots: BOOTS, warmRepeats: WARM, latency: LAT, table }, null, 2));
for (const r of table) console.log(`${r.name.padEnd(44)} cold ${String(r.coldMs).padStart(8)}  warm p50 ${String(r.warmP50).padStart(7)}  p95 ${String(r.warmP95).padStart(7)}  calls ${r.coldUpstreamCalls ?? '-'}  ${r.status.join(',')}`);
console.log(`→ ${out}`);
process.exit(0);

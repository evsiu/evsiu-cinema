// Round 9 · server speed against the fakes: Home / page snapshots (instant, rebuilt in the background, invalidated
// when a play stops), sign-in precompute, in-flight dedupe, a slow / hanging Seerr never blocking Home (deadline +
// cached data + circuit breaker), kids certifications persisted across a restart, compressed bodies cached by ETag,
// the image proxy (requested width up to `original`, never upscaled, Jellyfin maxWidth, sharp self-test, immutable
// cache) and trailers (Jellyfin local trailer, else Seerr relatedVideos → YouTube; GET /api/trailer cached 7 days).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { HomeData, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { pickTrailer } from '../../server/src/catalog/map';
import { loadSecret, Signer } from '../../server/src/security/security';
import { IDS } from '../fixtures/jellyfin';
import { FAKE_VIDEOS, startFakes, type Call } from './fakes';
import { spec, validateResponse } from './seerr-spec';

process.env.NODE_ENV = 'test';

type Fakes = Awaited<ReturnType<typeof startFakes>>;
const H = (s: string, extra: Record<string, string> = {}) => ({ 'x-evsiu-session': s, ...extra });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** how late timers fire on this machine right now (ms): wall-clock budgets below are widened by it, so a busy CPU is not a failing test while a real stall still is */
async function loopLag(): Promise<number> {
  let worst = 0;
  for (let i = 0; i < 12; i++) {
    const t = Date.now();
    await wait(5);
    worst = Math.max(worst, Date.now() - t - 5);
  }
  return worst;
}

async function stack(o: { env?: Record<string, string>; fakes?: Parameters<typeof startFakes>[0]; cache?: string } = {}) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(o.env ?? {})) {
    prev[k] = process.env[k];
    process.env[k] = v;
  }
  const fakes = await startFakes(o.fakes);
  const cache = o.cache ?? mkdtempSync(join(tmpdir(), 'evsiu-r9-'));
  const cfg = loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
    TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cache, WEB_DIR: '/nonexistent',
    NETFLIX_TOP10: 'on', NETFLIX_TOP10_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, NETFLIX_TOP10_GLOBAL_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv`,
  });
  const { app, catalog } = await buildApp(cfg);
  await app.ready();
  for (const [k, v] of Object.entries(prev)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  const login = async (profileId = IDS.edison, pin = '1234') => (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json().session as string;
  return { app, catalog: catalog as LiveCatalog, fakes, cache, cfg, login, close: async () => (await app.close(), await fakes.close()) };
}
const since = (f: Fakes, n: number) => f.calls.slice(n);
const seerrCalls = (cs: Call[]) => cs.filter((c) => c.server === 'seerr');

describe('Home snapshots, precompute and invalidation', () => {
  let s: Awaited<ReturnType<typeof stack>>;
  let sid = '';
  beforeAll(async () => {
    s = await stack({ env: { HOME_PRECOMPUTE: 'on' } });
    sid = await s.login();
  });
  afterAll(async () => s?.close());

  it('sign-in builds Home in the background; the Home request shares that build', async () => {
    const r = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
    expect(r.statusCode).toBe(200);
    expect(['built', 'fresh']).toContain(r.headers['x-evsiu-snapshot']);
    expect((r.json() as HomeData).rows.length).toBeGreaterThan(3);
    expect(s.catalog.speedStats().home.built).toBeLessThanOrEqual(1);
  });

  it('a repeat Home is served from the snapshot without a single upstream call', async () => {
    const n = s.fakes.calls.length;
    const r = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
    expect(r.headers['x-evsiu-snapshot']).toBe('fresh');
    expect(since(s.fakes, n)).toEqual([]);
  });

  it('concurrent Home reads after an invalidation share one build (in-flight dedupe)', async () => {
    s.catalog.touchHome((s.catalog.sessions.get(sid)!).userId);
    const built = s.catalog.speedStats().home.built;
    const n = s.fakes.calls.length;
    const rs = await Promise.all(Array.from({ length: 5 }, () => s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) })));
    for (const r of rs) expect(r.statusCode).toBe(200);
    expect(s.catalog.speedStats().home.built - built).toBe(5); // five reads waited…
    const resume = since(s.fakes, n).filter((c) => c.path === '/UserItems/Resume');
    expect(resume).toHaveLength(1); // …on one build
  });

  it('a play that stops rebuilds Home at once (Up Next moves), after Jellyfin got the stop', async () => {
    const n = s.fakes.calls.length;
    await s.app.inject({ method: 'POST', url: '/api/playback/report', headers: H(sid), payload: { itemId: IDS.meridian, mediaSourceId: IDS.meridian, playSessionId: 'ps-x', positionSec: 60, event: 'stop' } });
    // the rebuild starts after the stop is forwarded: wait for it (bounded), not a fixed 50 ms
    await vi.waitFor(() => expect(since(s.fakes, n).some((c) => c.path === '/UserItems/Resume')).toBe(true), { timeout: 10_000, interval: 10 });
    const cs = since(s.fakes, n);
    const stop = cs.findIndex((c) => c.path === '/Sessions/Playing/Stopped');
    const resume = cs.findIndex((c) => c.path === '/UserItems/Resume');
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(resume).toBeGreaterThan(stop);
    const r = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
    expect(r.statusCode).toBe(200);
  });

  it('Movies / Shows / service pages are snapshots per kids ceiling (a second profile reuses the adult page)', async () => {
    await s.app.inject({ method: 'GET', url: '/api/home/movie', headers: H(sid) });
    const n = s.fakes.calls.length;
    const r = await s.app.inject({ method: 'GET', url: '/api/home/movie', headers: H(sid) });
    expect(r.headers['x-evsiu-snapshot']).toBe('fresh');
    expect(since(s.fakes, n)).toEqual([]);
    expect((await s.app.inject({ method: 'GET', url: '/api/service/nope', headers: H(sid) })).statusCode).toBe(404);
  });

  it('API JSON is brotli-compressed once per ETag; If-None-Match costs a 304', async () => {
    const a = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid, { 'accept-encoding': 'br, gzip' }) });
    expect(a.headers['content-encoding']).toBe('br');
    expect(Number(a.headers['content-length'])).toBe(a.rawPayload.length);
    const { brotliDecompressSync } = await import('node:zlib');
    const plain = JSON.parse(brotliDecompressSync(a.rawPayload).toString()) as HomeData;
    expect(plain.rows.length).toBeGreaterThan(3);
    const b = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid, { 'accept-encoding': 'gzip' }) });
    expect(b.headers['content-encoding']).toBe('gzip');
    expect(b.headers.etag).toBe(a.headers.etag);
    const c = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid, { 'if-none-match': String(a.headers.etag) }) });
    expect(c.statusCode).toBe(304);
  });
});

describe('a slow or hanging Seerr never blocks Home', () => {
  let s: Awaited<ReturnType<typeof stack>>;
  let hang = false;
  beforeAll(async () => {
    s = await stack({
      env: { HOME_BUDGET_MS: '400', SEERR_TIMEOUT_MS: '700', SEERR_BREAKER_FAILURES: '3', SEERR_BREAKER_OPEN_MS: '60000', LOGIN_SEERR_MS: '150' },
      fakes: { seerrGate: () => (hang ? wait(5000) : undefined) },
    });
  });
  afterAll(async () => {
    hang = false;
    await s?.close();
  });

  it('cold Home with Seerr hanging answers within the budget with the Jellyfin rows, marked partial', async () => {
    hang = true;
    const lag = await loopLag();
    const t0 = Date.now();
    const sid = await s.login();
    expect(Date.now() - t0).toBeLessThan(1500 + lag * 5); // sign-in doesn't wait for the Seerr user lookup (the gate hangs for 5 s)
    const t1 = Date.now();
    const r = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
    expect(Date.now() - t1).toBeLessThan(1500 + lag * 5);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-evsiu-partial']).toBe('1');
    expect((r.json() as HomeData).rows.map((x) => x.id)).toContain('upnext');
  });

  it('repeated timeouts open the circuit: Seerr calls then fail at once', async () => {
    const b = s.catalog.seerr!.breaker;
    await vi.waitFor(() => expect(b.state).toBe('open'), { timeout: 15_000, interval: 25 }); // three 700 ms timeouts, however long a busy machine takes
    const lag = await loopLag();
    const t0 = Date.now();
    await expect(s.catalog.seerr!.trending()).rejects.toThrow(/circuit open/);
    expect(Date.now() - t0).toBeLessThan(50 + lag * 4); // at once: far below the 700 ms a real call would wait
  });

  it('once Seerr is back (half-open trial succeeds), Home fills in completely', async () => {
    hang = false;
    s.catalog.seerr!.breaker['openUntil'] = Date.now() - 1; // fast-forward the open period
    const sid = await s.login();
    let full: HomeData | null = null;
    for (let i = 0; i < 40 && !full; i++) {
      const r = await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) });
      if (!r.headers['x-evsiu-partial']) full = r.json() as HomeData;
      else await wait(250);
    }
    expect(full).not.toBeNull();
    expect(full!.rows.some((r) => r.id === 'top10-all' || r.id === 'trending')).toBe(true);
    expect(s.catalog.seerr!.breaker.state).toBe('closed');
  });
});

describe('kids certifications and Seerr users survive a restart (state DB)', () => {
  it('a restarted BFF looks no certification up again', async () => {
    const a = await stack();
    const kid = await a.login(IDS.kids, '');
    await a.app.inject({ method: 'GET', url: '/api/home', headers: H(kid) });
    expect(a.catalog.speedStats().certLookups).toBeGreaterThan(0);
    const cache = a.cache;
    await a.close();
    const b = await stack({ cache });
    const kid2 = await b.login(IDS.kids, '');
    const n = b.fakes.calls.length;
    const r = await b.app.inject({ method: 'GET', url: '/api/home', headers: H(kid2) });
    expect(r.statusCode).toBe(200);
    expect(b.catalog.speedStats().certLookups).toBe(0);
    // the Seerr user id came from the state DB too: no /user lookup at sign-in or since
    expect(seerrCalls(since(b.fakes, n)).filter((c) => c.path === '/api/v1/user')).toEqual([]);
    expect(seerrCalls(b.fakes.calls).filter((c) => c.path === '/api/v1/user')).toEqual([]);
    await b.close();
  });

  it('the startup warm (CATALOG_WARM_MIN) fills Home, kids pages and kids certifications before anyone asks', async () => {
    // a day with no holiday in season: in-season holiday rows (Christmas from late November) are per-profile theme searches the warm does not cover
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-08-12T19:00:00Z') });
    onTestFinished(() => void vi.useRealTimers());
    const a = await stack({ env: { CATALOG_WARM_MIN: '30' } });
    for (let i = 0; i < 100 && !a.catalog.lastWarm; i++) await wait(50);
    // the brand pages' collections are built right after the catalog warm: let them finish before counting upstream calls
    for (let i = 0; i < 200 && !a.catalog.brandsWarmedAt; i++) await wait(50);
    expect(a.catalog.brandsWarmedAt).not.toBeNull();
    expect(a.catalog.lastWarm?.error).toBeUndefined();
    expect(a.catalog.lastWarm!.pages).toBeGreaterThan(4);
    expect(a.catalog.lastWarm!.certs).toBeGreaterThan(0);
    const kid = await a.login(IDS.kids, '');
    const n = a.fakes.calls.length;
    const lookups = a.catalog.speedStats().certLookups;
    await a.app.inject({ method: 'GET', url: '/api/home', headers: H(kid) });
    // the catalog rows' certifications are all known; only per-profile rows (Because you watched) may still ask
    expect(a.catalog.speedStats().certLookups - lookups).toBeLessThan(5);
    // (Because you watched ranks related titles per seed title: its keyword lists, sorted by votes, are per-title reads, not catalog rows)
    expect(since(a.fakes, n).filter((c) => c.path.includes('/discover/') && c.query.sortBy !== 'vote_count.desc')).toEqual([]);
    // the 10-min persist rewrites the ~20 MB cache file only when something in it changed
    expect(await a.catalog.persistCaches()).toBeGreaterThan(0);
    expect(await a.catalog.persistCaches()).toBe(0);
    await a.close();
    // the catalog caches were written for the next start
    const { existsSync } = await import('node:fs');
    expect(existsSync(join(a.cache, 'catalog-cache.json'))).toBe(true);
  });
});

describe('image proxy: resolution, quality, caching', () => {
  let s: Awaited<ReturnType<typeof stack>>;
  let signer: Signer;
  const img = (src: string, w: number) => `/api/img?src=${encodeURIComponent(src)}&sig=${signer.sign(src)}&w=${w}`;
  beforeAll(async () => {
    s = await stack({ fakes: { realisticImages: true } });
    signer = new Signer(loadSecret(s.cfg.cacheDir));
  });
  afterAll(async () => s?.close());

  it('/healthz reports the sharp self-test (AVIF, WebP and JPEG encode)', async () => {
    const h = (await s.app.inject({ method: 'GET', url: '/healthz' })).json() as { images: { sharp: boolean; formats: string[] } };
    expect(h.images.sharp).toBe(true);
    expect(h.images.formats.sort()).toEqual(['avif', 'jpeg', 'webp']);
  });

  it('a 3440-px hero gets TMDB `original`, resized (never upscaled), immutable; AVIF up to 1280 px, WebP above', async () => {
    const n = s.fakes.calls.length;
    const first = await s.app.inject({ method: 'GET', url: img('tmdb:w1280:/heroB.jpg', 3440), headers: { accept: 'image/avif,image/webp' } });
    expect(first.statusCode).toBe(200);
    // a slow encode: the cold miss may answer with TMDB's original (short cache) while the WebP is made
    if (first.headers['x-evsiu-image'] === 'original') {
      expect(first.headers['cache-control']).toBe('public, max-age=600');
      for (let i = 0; i < 50 && (await s.app.inject({ method: 'GET', url: img('tmdb:w1280:/heroB.jpg', 3440), headers: { accept: 'image/avif,image/webp' } })).headers['x-evsiu-image']; i++) await wait(100);
    }
    const r = await s.app.inject({ method: 'GET', url: img('tmdb:w1280:/heroB.jpg', 3440), headers: { accept: 'image/avif,image/webp' } });
    // wider than IMAGE_AVIF_MAX_W (1280): WebP q85 (AVIF at this size costs > 1 s to encode on first view)
    expect(r.headers['content-type']).toBe('image/webp');
    // (a cold small picture may also go out as the original while the encode slot is busy: wait for its variant)
    let small = await s.app.inject({ method: 'GET', url: img('tmdb:w500:/heroPoster.jpg', 480), headers: { accept: 'image/avif,image/webp' } });
    for (let i = 0; i < 50 && small.headers['x-evsiu-image']; i++) {
      await wait(100);
      small = await s.app.inject({ method: 'GET', url: img('tmdb:w500:/heroPoster.jpg', 480), headers: { accept: 'image/avif,image/webp' } });
    }
    expect(small.headers['content-type']).toBe('image/avif');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(since(s.fakes, n).find((c) => c.server === 'tmdb')!.path).toBe('/t/p/original/heroB.jpg');
    const { default: sharp } = await import('sharp');
    const meta = await sharp(r.rawPayload).metadata();
    expect(meta.width).toBe(2000); // the fake's original is 2000 px: not enlarged to 3840
  });

  it('posters: the smallest TMDB size ≥ the asked width', async () => {
    const n = s.fakes.calls.length;
    await s.app.inject({ method: 'GET', url: img('tmdb:w500:/posterX.jpg', 640), headers: { accept: 'image/webp' } });
    expect(since(s.fakes, n).find((c) => c.server === 'tmdb')!.path).toBe('/t/p/w780/posterX.jpg');
  });

  it('Jellyfin art is asked with maxWidth (Jellyfin never upscales) at high quality', async () => {
    const n = s.fakes.calls.length;
    await s.app.inject({ method: 'GET', url: img(`jf:${IDS.meridian}:Backdrop:tagB:1920`, 2560), headers: { accept: 'image/avif' } });
    const c = since(s.fakes, n).find((x) => x.path.includes('/Images/'))!;
    expect(c.query).toMatchObject({ maxWidth: '2560', quality: '96' });
    expect(c.query.fillWidth).toBeUndefined();
  });

  it('ten cards asking for the same image at once cause one upstream fetch', async () => {
    const n = s.fakes.calls.length;
    const rs = await Promise.all(Array.from({ length: 10 }, () => s.app.inject({ method: 'GET', url: img('tmdb:w500:/sameposter.jpg', 342), headers: { accept: 'image/webp' } })));
    for (const r of rs) expect(r.statusCode).toBe(200);
    expect(since(s.fakes, n).filter((c) => c.server === 'tmdb')).toHaveLength(1);
  });
});

describe('trailers', () => {
  let s: Awaited<ReturnType<typeof stack>>;
  let sid = '';
  beforeAll(async () => {
    s = await stack();
    sid = await s.login();
  });
  afterAll(async () => s?.close());

  it('the fake videos match Seerr’s MovieDetails.relatedVideos (RelatedVideo schema)', () => {
    const errs = validateResponse('GET', '/movie/{movieId}', { id: 1, relatedVideos: FAKE_VIDEOS });
    expect(errs).toEqual([]);
    const rv = (spec.components as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas.RelatedVideo.properties;
    expect(Object.keys(rv).sort()).toEqual(['key', 'name', 'site', 'size', 'type', 'url']);
  });

  it('pickTrailer: YouTube Trailer over Teaser, "Official" first, then the larger size; nothing without a trailer', () => {
    expect(pickTrailer(FAKE_VIDEOS)).toMatchObject({ kind: 'youtube', key: 'Official001', name: 'Official Trailer', alts: ['FanCut00001', 'TeaserAAAA1', 'Featurette1'] });
    expect(pickTrailer([FAKE_VIDEOS[0], FAKE_VIDEOS[1]])).toMatchObject({ key: 'TeaserAAAA1' });
    // no trailer or teaser: whatever TMDB has (clip > featurette > behind the scenes), best first; nothing at all → nothing
    expect(pickTrailer([FAKE_VIDEOS[0]])).toMatchObject({ key: 'Featurette1' });
    expect(pickTrailer([{ key: 'BTSbtsbts01', type: 'Behind the Scenes', site: 'YouTube' }, { key: 'ClipClip0001', type: 'Clip', site: 'YouTube' }])).toMatchObject({ key: 'ClipClip0001', alts: ['BTSbtsbts01'] });
    expect(pickTrailer([])).toBeUndefined();
    expect(pickTrailer([{ key: 'x', site: 'Vimeo', type: 'Trailer' }])).toBeUndefined();
  });

  it('the title page carries the trailer: YouTube from Seerr when the NAS has no local one', async () => {
    const t = (await s.app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900001', headers: H(sid) })).json() as TitleDetail;
    expect(t.trailer).toMatchObject({ kind: 'youtube', key: 'Official001', name: 'Official Trailer' });
  });

  it('a Jellyfin local trailer wins (title page and /api/trailer, by NAS id or TMDB id)', async () => {
    const l = await stack({ fakes: { localTrailers: [IDS.lowtide] } });
    const lsid = await l.login();
    const t = (await l.app.inject({ method: 'GET', url: `/api/title/show/jf-${IDS.lowtide}`, headers: H(lsid) })).json() as TitleDetail;
    expect(t.trailer).toEqual({ kind: 'local', name: 'Trailer' });
    for (const id of [`jf-${IDS.lowtide}`, 'tmdb-tv-900101']) expect((await l.app.inject({ method: 'GET', url: `/api/trailer/show/${id}`, headers: H(lsid) })).json()).toEqual({ trailer: { kind: 'local', name: 'Trailer' } });
    await l.close();
  });

  it('GET /api/trailer/:kind/:id: one Seerr detail call, then cached (7 days); TV uses /tv/{id}', async () => {
    const n = s.fakes.calls.length;
    const a = (await s.app.inject({ method: 'GET', url: '/api/trailer/show/tmdb-tv-900101', headers: H(sid) })).json();
    const b = (await s.app.inject({ method: 'GET', url: '/api/trailer/show/tmdb-tv-900101', headers: H(sid) })).json();
    expect(a).toEqual({ trailer: { kind: 'youtube', key: 'LowTide_T1', name: 'Season 1 Teaser' } });
    expect(b).toEqual(a);
    expect(seerrCalls(since(s.fakes, n)).filter((c) => c.path === '/api/v1/tv/900101')).toHaveLength(1);
    expect((await s.app.inject({ method: 'GET', url: '/api/trailer/movie/nope', headers: H(sid) })).statusCode).toBe(400);
  });

  it('kids only get trailers of titles their profile may see', async () => {
    const kid = await s.login(IDS.kids, '');
    const r = (await s.app.inject({ method: 'GET', url: '/api/trailer/movie/tmdb-movie-900001', headers: H(kid) })).json();
    expect(r).toEqual({ trailer: null }); // The Long Meridian is PG-13; the kids ceiling is PG
  });

  it('Home rows carry a trailer once it is known (no extra upstream call while building Home)', async () => {
    await s.app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900001', headers: H(sid) });
    s.catalog.touchHome(s.catalog.sessions.get(sid)!.userId);
    const h = (await s.app.inject({ method: 'GET', url: '/api/home', headers: H(sid) })).json() as HomeData;
    const all = [...h.hero, ...h.rows.flatMap((r) => r.items.map((i) => i.title))];
    const ms = all.filter((t) => t.tmdbId === 900001);
    expect(ms.length).toBeGreaterThan(0);
    for (const m of ms) expect(m.trailer).toMatchObject({ kind: 'youtube', key: 'Official001', name: 'Official Trailer' });
  });
});

describe('image proxy under failure: bounded, retried once, negative-cached, never hung', () => {
  it('a 500 is retried once, then answered at once with a fallback reason; the next ask hits the negative cache', async () => {
    const s = await stack({ fakes: { imageFailRate: 1 } });
    const sg = new Signer(loadSecret(s.cfg.cacheDir));
    const src = 'tmdb:w500:/broken.jpg';
    const url = `/api/img?src=${encodeURIComponent(src)}&sig=${sg.sign(src)}&w=342`;
    const n = s.fakes.calls.length;
    const r = await s.app.inject({ method: 'GET', url });
    expect(r.statusCode).toBe(502);
    expect(r.headers['x-evsiu-fallback']).toBe('upstream-error');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ fallback: 'proc' });
    expect(since(s.fakes, n).filter((c) => c.server === 'tmdb')).toHaveLength(2); // one retry
    const m = s.fakes.calls.length;
    const again = await s.app.inject({ method: 'GET', url });
    expect(again.statusCode).toBe(502);
    expect(since(s.fakes, m).filter((c) => c.server === 'tmdb')).toHaveLength(0);
    await s.close();
  });

  it('a hanging CDN times out (IMAGE_FETCH_TIMEOUT_MS) instead of holding the <img> open', async () => {
    const s = await stack({ env: { IMAGE_FETCH_TIMEOUT_MS: '250' }, fakes: { latencyRange: { images: [3000, 3000] } } });
    const sg = new Signer(loadSecret(s.cfg.cacheDir));
    const src = 'tmdb:w500:/slow.jpg';
    const t0 = Date.now();
    const r = await s.app.inject({ method: 'GET', url: `/api/img?src=${encodeURIComponent(src)}&sig=${sg.sign(src)}&w=342` });
    expect(Date.now() - t0).toBeLessThan(1800);
    expect(r.statusCode).toBe(502);
    expect(r.headers['x-evsiu-fallback']).toBe('timeout');
    await s.close();
  });

  it('a cold miss on a busy encode pool sends the original at once (short cache); the optimized copy follows', async () => {
    const s = await stack({ env: { IMAGE_ENCODE_WAIT_MS: '0' }, fakes: { realisticImages: true } });
    const sg = new Signer(loadSecret(s.cfg.cacheDir));
    const src = 'tmdb:w500:/passposter.jpg';
    const url = `/api/img?src=${encodeURIComponent(src)}&sig=${sg.sign(src)}&w=342`;
    const a = await s.app.inject({ method: 'GET', url, headers: { accept: 'image/avif,image/webp' } });
    expect(a.statusCode).toBe(200);
    expect(a.headers['x-evsiu-image']).toBe('original');
    expect(a.headers['content-type']).toBe('image/jpeg');
    let b = a;
    for (let i = 0; i < 50 && b.headers['x-evsiu-image']; i++) {
      await wait(50);
      b = await s.app.inject({ method: 'GET', url, headers: { accept: 'image/avif,image/webp' } });
    }
    expect(b.headers['content-type']).toBe('image/avif');
    expect(b.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    await s.close();
  });
});

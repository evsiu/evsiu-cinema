// Ephemeral library · the janitor (server/src/pipeline/janitor.ts) against fake Jellyfin / Seerr / Radarr / Sonarr:
//   · the exact Radarr / Sonarr / Seerr / Jellyfin calls, dry vs on, audit entries, Seerr reset, Jellyfin refresh;
//   · every Radarr / Sonarr request checked against contracts/*-openapi.json, every Seerr call against seerr-api.yml;
//   · SIMULATION: Get a movie → import → a profile watches 95 % → clock + 25 h → the janitor deletes it (Radarr + Seerr
//     reset) → the title shows On demand → re-request → re-import → the resume position is written back;
//   · a series with two profiles at different episodes;
//   · the admin API (admin only, rate-limited, audit-logged) and the title page's "Leaves the NAS" line.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatusResponse } from '../../shared/api';
import type { JanitorRunView, JanitorStatus, PlaybackSession, TitleDetail } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { janitorConfigFromEnv, type Janitor } from '../../server/src/pipeline/janitor';
import * as J from '../fixtures/jellyfin';
import { fakeArrMovie, fakeArrSeries, startFakeArrs, startFakes, type Call } from './fakes';
import { matchOperation, validateQuery } from './seerr-spec';

process.env.NODE_ENV = 'test';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HARBOR = J.HARBOR_TMDB;
const LOWTIDE = 900101;
const MIA = 'cccc0000bbbbccccddddeeee00000042';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let arrs: Awaited<ReturnType<typeof startFakeArrs>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let jan: Janitor;
let admin = '';
let kids = '';
const H = (s = admin) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const seerrSince = (n: number) => fakes.calls.slice(n).filter((c) => c.server === 'seerr');
const jfSince = (n: number) => fakes.calls.slice(n).filter((c) => c.server === 'jellyfin');
const arrSince = (n: number) => arrs.calls.slice(n);
const writes = (n: number) => arrSince(n).filter((c) => c.method !== 'GET').map((c) => `${c.app} ${c.method} ${c.path}${Object.keys(c.query).length ? `?${new URLSearchParams(c.query)}` : ''}`);
const status = async (s = admin) => (await app.inject({ method: 'GET', url: '/api/admin/janitor', headers: H(s) })).json() as JanitorStatus;
/** "Clean up now" through the API (rate-limited: a few a minute) */
const runApi = async (s = admin) => (await app.inject({ method: 'POST', url: '/api/admin/janitor/run', headers: H(s) })).json() as JanitorRunView;
/** the same run, without spending the rate limit */
const run = () => jan.run('manual', { id: J.IDS.edison, name: 'Edison', ip: '127.0.0.1' });
const audit = (action: string) => catalog.state.audit.list({ limit: 500 }).filter((a) => a.action === action);
const seerrProblems = (cs: Call[]) =>
  cs.flatMap((c) => {
    const m = matchOperation(c.method, c.path.replace(/^\/api\/v1/, ''));
    return m ? validateQuery(m, c.query) : [`${c.method} ${c.path} not in seerr-api.yml`];
  });
const offset = (ms: number) => (jan.clock = () => Date.now() + ms);
async function untilReady(titleId: string): Promise<StatusResponse> {
  let st: StatusResponse | undefined;
  for (let i = 0; i < 10; i++) {
    st = (await app.inject({ method: 'GET', url: `/api/status/${titleId}`, headers: H() })).json() as StatusResponse;
    if (st.event.step === 'ready') break;
  }
  return st!;
}

// This file exercises the janitor's MECHANICS (plan, delete, unmonitor, Seerr reset, re-request, resume) at the original long windows;
// the production defaults are the short ones (2 h / 12 h / 24 h, next 1) and are asserted in 'configuration' below and in tests/unit/retention.test.ts.
const LEGACY = { JANITOR_FINISHED_GRACE_H: '24', JANITOR_UNSTARTED_H: '168', JANITOR_IDLE_H: '72', KEEP_NEXT_EPISODES: '2' };
const SAVED: Record<string, string | undefined> = {};
beforeAll(async () => {
  for (const [k, v] of Object.entries(LEGACY)) { SAVED[k] = process.env[k]; process.env[k] = v; }
  fakes = await startFakes();
  // Radarr's delete makes the file (and so the Jellyfin item) disappear; Seerr isn't told — still "available"
  arrs = await startFakeArrs({
    onMovieDeleted: (m) => {
      if (m.tmdbId === HARBOR) Object.assign(fakes.state.harbor, { state: 'evicted', seerrStale: true });
    },
  });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-r12-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app, catalog } = (await buildApp(cfg, {
    janitorArrs: [
      { name: 'radarr', kind: 'radarr', e: { url: arrs.radarrUrl, apiKey: 'rk' } },
      { name: 'sonarr', kind: 'sonarr', e: { url: arrs.sonarrUrl, apiKey: 'sk' } },
    ],
  })) as { app: FastifyInstance; catalog: LiveCatalog });
  await app.ready();
  jan = (app as unknown as { janitor: Janitor }).janitor;
  admin = await login(J.IDS.edison, '1234');
  kids = await login(J.IDS.kids);
});
afterAll(async () => {
  for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await app?.close();
  await fakes?.close();
  await arrs?.close();
});

describe('configuration', () => {
  it('this file runs with the long windows (env), the production defaults are 2 h / 24 h / 12 h and the next 1 episode', () => {
    expect(jan.cfg).toMatchObject({ mode: 'on', everyMin: 30, firstMin: 5, finishedGraceH: 24, unstartedDays: 7, idleDays: 3, nextEpisodes: 2, roots: ['/media/movies', '/media/tv'] });
    expect(janitorConfigFromEnv({})).toMatchObject({ finishedGraceH: 2, unstartedDays: 1, idleDays: 0.5, nextEpisodes: 1 });
    expect(janitorConfigFromEnv({ JANITOR_FINISHED_GRACE_H: '6', JANITOR_IDLE_H: '36', JANITOR_UNSTARTED_H: '48' })).toMatchObject({ finishedGraceH: 6, idleDays: 1.5, unstartedDays: 2 });
  });
});

describe('admin API', () => {
  it('admin only: Kids get 403, no session 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/janitor', headers: H(kids) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/janitor/run', headers: H(kids) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/janitor' })).statusCode).toBe(401);
  });
  it('lists what is on the NAS (nothing yet)', async () => {
    const st = await status();
    expect(st).toMatchObject({ mode: 'on', enabled: true, plan: [], onNas: [], totalBytes: 0, rules: { idleDays: 3 } });
  });
});

describe('SIMULATION: Get → import → 95 % watched → idle window → deleted → On demand → re-request → resume restored', () => {
  it('Get the movie: Seerr request, import, Radarr has the file', async () => {
    Object.assign(fakes.state.harbor, { state: 'evicted', generation: 1, polls: 0 });
    catalog.invalidateIndex();
    const before = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900033', headers: H() })).json() as TitleDetail;
    expect(before.availability.state).toBe('ondemand');
    expect((await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900033' } })).statusCode).toBe(200);
    const st = await untilReady('tmdb-movie-900033');
    expect(st.jellyfinId).toBe(J.harborId(2));
    arrs.state.movies.push(fakeArrMovie(11, HARBOR, 'Quiet Harbor', Date.now() - HOUR, 6e9));
  });

  it('Edison watches 95 % (57 s of 60): finished, but it leaves on the idle clock (3 days here), not because it was finished', async () => {
    const s = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900033', headers: H(), payload: {} })).json() as PlaybackSession;
    for (const [pos, event] of [[30, 'progress'], [57, 'stop']] as const)
      await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: pos, event } });
    expect(catalog.state.ledger.get(J.IDS.edison, `movie:tmdb:${HARBOR}`)).toMatchObject({ positionSec: 57, durationSec: 60 });
    const st = await status();
    expect(st.plan).toEqual([]);
    const h = st.onNas.find((x) => x.titleId === 'tmdb-movie-900033')!;
    expect(h).toMatchObject({ kind: 'movie', sizeBytes: 6e9, reason: 'idle', why: 'Leaves if nobody plays it for 3 days' });
    expect(Date.parse(h.leavesAt!) - Date.now()).toBeGreaterThan(71 * HOUR);
    expect(st.totalBytes).toBe(6e9);
    // every profile's title page says so
    for (const who of [admin, kids]) {
      const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900033', headers: H(who) })).json() as TitleDetail;
      if (who === admin) expect(t.nasLeaves).toMatchObject({ why: 'Leaves if nobody plays it for 3 days' });
      if (who === admin) expect(Date.parse(t.nasLeaves!.at)).toBe(Date.parse(h.leavesAt!));
    }
  });

  it('a download in progress is skipped', async () => {
    arrs.state.radarrQueue = [{ id: 1, movieId: 11 }];
    offset(73 * HOUR);
    const st = await status();
    expect(st.plan).toEqual([]);
    expect(st.onNas[0]).toMatchObject({ reason: 'downloading', leavesAt: null });
    arrs.state.radarrQueue = [];
  });

  it('dry mode: + 73 h the plan says delete; nothing is deleted, the would-be action is audited', async () => {
    jan.cfg.mode = 'dry';
    const st = await status();
    expect(st.plan).toEqual([expect.objectContaining({ titleId: 'tmdb-movie-900033', action: 'delete-movie', reason: 'idle', sizeBytes: 6e9 })]);
    const n = arrs.calls.length;
    const sn = fakes.calls.length;
    const r = await runApi();
    // (the fake Seerr's 3-day-old Ashfall request that no fake arr holds is the dead-request sweep's: tests/unit/replay-storage.test.ts)
    expect({ ...r, actions: r.actions.filter((x) => x.action !== 'clear-request') }).toMatchObject({ mode: 'dry', done: 0, freedBytes: 0, errors: [], actions: [{ action: 'delete-movie', dry: true }] });
    expect(writes(n)).toEqual([]);
    expect(seerrSince(sn).filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(audit('janitor.delete-movie')[0]).toMatchObject({ target: 'tmdb-movie-900033', ok: true, detail: expect.objectContaining({ dryRun: true, reason: 'idle' }) });
    expect(audit('janitor.run')[0]).toMatchObject({ actor: J.IDS.edison, ok: true, detail: expect.objectContaining({ mode: 'dry', trigger: 'manual' }) });
    expect(arrs.state.movies).toHaveLength(1);
  });

  it('on: Radarr deletes movie + files, Seerr forgets the request and the media, Jellyfin rescans; every call is in the specs', async () => {
    jan.cfg.mode = 'on';
    // Edison has it on My List (a Jellyfin favourite: it is on the NAS)
    expect((await app.inject({ method: 'POST', url: '/api/mylist', headers: H(), payload: { titleId: `tmdb-movie-${HARBOR}`, on: true } })).json()).toEqual({ ok: true, via: 'jellyfin' });
    const n = arrs.calls.length;
    const sn = fakes.calls.length;
    const r = await run();
    expect(r).toMatchObject({ mode: 'on', done: 1, freedBytes: 6e9, errors: [] });
    expect(writes(n)).toEqual(['radarr DELETE /api/v3/movie/11?deleteFiles=true&addImportExclusion=false']);
    expect(arrSince(n).every((c) => c.key === 'rk' || c.key === 'sk')).toBe(true);
    const sd = seerrSince(sn).filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(sd).toEqual(['/api/v1/request/3302', '/api/v1/media/33']);
    // My List keeps it: the favourite went with the Jellyfin item, so it is put on Edison's Seerr watchlist AFTER the media reset
    const wl = seerrSince(sn).filter((c) => c.path === '/api/v1/watchlist' && c.method === 'POST');
    expect(wl).toHaveLength(1);
    expect(seerrSince(sn).findIndex((c) => c === wl[0])).toBeGreaterThan(seerrSince(sn).findIndex((c) => c.path === '/api/v1/media/33'));
    expect(fakes.state.watchlist?.some((w) => w.tmdbId === HARBOR && w.mediaType === 'movie')).toBe(true);
    expect(audit('janitor.mylist.keep')[0]).toMatchObject({ target: `tmdb-movie-${HARBOR}`, ok: true, detail: { profiles: 1 } });
    expect(fakes.state.seerrDeleted).toEqual({ requests: [3302], media: [33] });
    expect(seerrProblems(seerrSince(sn))).toEqual([]);
    // Jellyfin: the item itself is deleted (a scan keeps items whose folder became empty), then the libraries rescan
    const jfCalls = jfSince(sn).filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
    expect(jfCalls.filter((c) => c.startsWith('DELETE'))).toEqual([`DELETE /Items/${J.harborId(2)}`]);
    expect(jfCalls.indexOf(`DELETE /Items/${J.harborId(2)}`)).toBeLessThan(jfCalls.indexOf('POST /Items/lib-movies/Refresh'));
    expect(fakes.state.jfDeleted).toEqual([J.harborId(2)]);
    expect(audit('janitor.jellyfin.delete')[0]).toMatchObject({ target: 'tmdb-movie-900033', ok: true, detail: { items: [J.harborId(2)] } });
    expect(jfSince(sn).filter((c) => c.method === 'POST' && /^\/Items\/lib-movies(-4k)?\/Refresh$/.test(c.path)).map((c) => c.path).sort()).toEqual(['/Items/lib-movies-4k/Refresh', '/Items/lib-movies/Refresh']);
    // audited with the reason
    expect(audit('janitor.delete-movie').find((a) => !a.detail?.dryRun)).toMatchObject({ target: 'tmdb-movie-900033', ok: true, detail: expect.objectContaining({ reason: 'idle', why: 'Nobody watched it for 3 days', sizeBytes: 6e9, app: 'radarr', arrId: 11 }) });
    expect(audit('janitor.seerr.reset')[0]).toMatchObject({ target: 'tmdb-movie-900033', ok: true, detail: { mediaId: 33, requests: [3302] } });
    expect(audit('janitor.jellyfin.refresh')[0]).toMatchObject({ target: 'movies', ok: true });
    expect(arrs.problems).toEqual([]);
  });

  it('the title shows "On demand" again; the ledger still has the position', async () => {
    const t = (await app.inject({ method: 'GET', url: '/api/title/movie/tmdb-movie-900033', headers: H() })).json() as TitleDetail;
    expect(t.availability.state).toBe('ondemand');
    expect(t.nasLeaves).toBeUndefined();
    expect(catalog.state.ledger.get(J.IDS.edison, `movie:tmdb:${HARBOR}`)).toMatchObject({ positionSec: 57, durationSec: 60 });
    expect((await status()).onNas).toEqual([]);
    // still on My List (from the watchlist now), shown On demand
    const list = (await app.inject({ method: 'GET', url: '/api/mylist', headers: H() })).json() as { id: string }[];
    expect(list.map((x) => x.id)).toContain(`tmdb-movie-${HARBOR}`);
    expect(t.user?.inMyList).toBe(true);
  });

  it('re-request → re-import under a new item id → the ledger writes the position back; the new copy gets 7 days', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/request', headers: H(), payload: { titleId: 'tmdb-movie-900033' } })).statusCode).toBe(200);
    const st = await untilReady('tmdb-movie-900033');
    expect(st.jellyfinId).toBe(J.harborId(3));
    await catalog.indexSync;
    expect(fakes.state.userData.get(J.IDS.edison)?.get(J.harborId(3))?.PlaybackPositionTicks).toBe(57 * 10_000_000);
    arrs.state.movies.push(fakeArrMovie(12, HARBOR, 'Quiet Harbor', jan.clock(), 6e9));
    // Edison finished the earlier copy; the re-requested one isn't "finished" — 7 days from its import
    const h = (await status()).onNas.find((x) => x.titleId === 'tmdb-movie-900033')!;
    expect(h).toMatchObject({ reason: 'unstarted' });
    expect(Date.parse(h.leavesAt!) - jan.clock()).toBeCloseTo(7 * DAY, -5);
    arrs.state.movies = [];
    offset(0);
  });
});

describe('series: two profiles at different episodes', () => {
  const ep = (profile: string, e: number, o: { played?: boolean; pos?: number; at: number }) =>
    catalog.state.ledger.record(profile, { key: `ep:tmdb:${LOWTIDE}:s1e${e}`, kind: 'episode', tmdb: LOWTIDE, season: 1, episode: e, title: 'Low Tide', durationSec: 3000, positionSec: o.pos ?? 0, played: o.played, at: o.at, source: 'report' });
  beforeAll(() => {
    fakeArrSeries(arrs.state, 21, LOWTIDE, 990101, 'Low Tide', 6, Date.now() - 5 * DAY);
    // Edison finished E1–E3 and is on E4; Mia finished E1 and is on E2
    for (const e of [1, 2, 3]) ep(J.IDS.edison, e, { played: true, at: Date.now() - 3 * DAY + e * HOUR });
    ep(J.IDS.edison, 4, { pos: 900, at: Date.now() - 2 * HOUR });
    ep(MIA, 1, { played: true, at: Date.now() - 2 * DAY });
    ep(MIA, 2, { pos: 300, at: Date.now() - 3 * HOUR });
  });

  it('while both are watching nothing goes, not even E1 that both finished (retention is time-based, never tied to finishing)', async () => {
    const st = await status();
    expect(st.plan).toEqual([]);
  });

  it('nothing of E2–E6 goes while both are watching (each one’s current episode and the next 2)', async () => {
    offset(2 * DAY);
    expect((await status()).plan).toEqual([]);
  });

  it('both idle but an episode is still wanted: files go one by one and are unmonitored; the series stays', async () => {
    arrs.state.episodes.push({ id: 21007, seriesId: 21, seasonNumber: 1, episodeNumber: 7, title: 'Episode 7', monitored: true, hasFile: false, episodeFileId: 0 });
    offset(4 * DAY);
    const st = await status();
    expect(st.plan.length).toBeGreaterThan(0);
    // E1-E4 (watched, finished or part-way) by the idle clock, E5-E6 (never started) 7 days after import: every file, no series delete
    expect(st.plan.map((i) => `${i.title}:${i.reason}`).sort()).toEqual(['Low Tide S1 · E1:idle', 'Low Tide S1 · E2:idle', 'Low Tide S1 · E3:idle', 'Low Tide S1 · E4:idle', 'Low Tide S1 · E5:unstarted', 'Low Tide S1 · E6:unstarted']);
    const n = arrs.calls.length;
    const sn = fakes.calls.length;
    const r = await run();
    expect(r).toMatchObject({ done: st.plan.length, errors: [] });
    const w = writes(n);
    expect(w).toContain('sonarr DELETE /api/v3/episodefile/2101');
    expect(w).toContain('sonarr PUT /api/v3/episode/monitor');
    expect(arrs.state.episodes.find((e) => e.id === 21001)).toMatchObject({ monitored: false, hasFile: false });
    // a partial clean-up leaves Seerr alone; Jellyfin's TV libraries rescan
    expect(seerrSince(sn).filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(jfSince(sn).some((c) => c.path === '/Items/lib-shows/Refresh')).toBe(true);
    expect(jfSince(sn).filter((c) => c.method === 'DELETE').map((c) => c.path)).toContain(`/Items/${J.IDS.ep1}`);
    expect(audit('janitor.unmonitor')[0]).toMatchObject({ target: 'sonarr', ok: true });
    expect(arrs.state.series).toHaveLength(1);
    expect(arrs.problems).toEqual([]);
    arrs.state.episodes = arrs.state.episodes.filter((e) => e.id !== 21007);
  });

  it('16 days later, nothing wanted: the series leaves Sonarr, and Seerr forgets it', async () => {
    offset(16 * DAY);
    const st = await status();
    expect(st.plan).toEqual([expect.objectContaining({ kind: 'series', action: 'delete-series', reason: 'series-done', titleId: 'tmdb-tv-900101' })]);
    const n = arrs.calls.length;
    const sn = fakes.calls.length;
    const r = await run();
    expect(r).toMatchObject({ done: 1, freedBytes: 0, errors: [] }); // its files already left one by one while E7 was wanted
    expect(writes(n)).toEqual(['sonarr DELETE /api/v3/series/21?deleteFiles=true&addImportListExclusion=false']);
    expect(seerrSince(sn).filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/v1/media/12']);
    expect(jfSince(sn).filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/Items/${J.IDS.lowtide}`]);
    expect(seerrProblems(seerrSince(sn))).toEqual([]);
    expect(arrs.state.series).toEqual([]);
    expect(audit('janitor.delete-series')[0]).toMatchObject({ target: 'tmdb-tv-900101', ok: true });
    // the ledger is untouched: everyone's place is still there for a re-request
    expect(catalog.state.ledger.get(MIA, `ep:tmdb:${LOWTIDE}:s1e2`)).toMatchObject({ positionSec: 300 });
    expect(arrs.problems).toEqual([]);
    offset(0);
  });
});

describe('manual "Remove from NAS"', () => {
  it('deletes one title everywhere (files + import exclusion), is admin only and audited', async () => {
    arrs.state.movies.push(fakeArrMovie(61, HARBOR, 'Quiet Harbor', Date.now() - HOUR, 6e9));
    expect((await app.inject({ method: 'POST', url: '/api/admin/janitor/remove', headers: H(kids), payload: { titleId: `tmdb-movie-${HARBOR}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/janitor/remove', headers: H(), payload: { titleId: 'nope' } })).statusCode).toBe(400);
    const n = arrs.calls.length;
    const res = await app.inject({ method: 'POST', url: '/api/admin/janitor/remove', headers: H(), payload: { titleId: `tmdb-movie-${HARBOR}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ title: 'Quiet Harbor', removed: 1, freedBytes: 6e9, errors: [] });
    expect(writes(n)).toEqual(['radarr DELETE /api/v3/movie/61?deleteFiles=true&addImportExclusion=false']);
    expect(arrs.state.movies).toEqual([]);
    expect(audit('janitor.manual.delete-movie')[0]).toMatchObject({ target: `tmdb-movie-${HARBOR}`, ok: true });
    // a title that isn't on the NAS is a 404, not a silent success
    await expect(jan.removeTitle('movie', HARBOR, { id: J.IDS.edison, name: 'Edison' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('row removal offloads (Continue Watching / Recently played / Ready to play)', () => {
  const rec = (profile: string, pos: number) =>
    catalog.state.ledger.record(profile, { key: `movie:tmdb:${HARBOR}`, kind: 'movie', tmdb: HARBOR, title: 'Quiet Harbor', durationSec: 6000, positionSec: pos, at: Date.now(), source: 'report' });
  const me = { id: J.IDS.edison, name: 'Edison' };
  it('keeps the title while ANOTHER profile is part-way through it', async () => {
    arrs.state.movies.push(fakeArrMovie(62, HARBOR, 'Quiet Harbor', Date.now() - HOUR, 5e9));
    rec(MIA, 1200);
    const n = arrs.calls.length;
    const r = await jan.removeTitle('movie', HARBOR, me, { forProfile: J.IDS.edison, action: 'row.offload' });
    expect(r).toMatchObject({ removed: 0, kept: expect.stringContaining('another profile') });
    expect(writes(n)).toEqual([]);
    expect(audit('row.offload.kept')[0]).toMatchObject({ target: `tmdb-movie-${HARBOR}` });
  });
  it('the profile removing it does not hold it: offloaded with no import exclusion', async () => {
    const n = arrs.calls.length;
    const r = await jan.removeTitle('movie', HARBOR, { id: MIA, name: 'Mia' }, { forProfile: MIA, action: 'row.offload' });
    expect(r).toMatchObject({ removed: 1, freedBytes: 5e9, errors: [] });
    expect(writes(n)).toEqual(['radarr DELETE /api/v3/movie/62?deleteFiles=true&addImportExclusion=false']);
    expect(audit('row.offload.delete-movie')[0]).toMatchObject({ ok: true });
    // nothing on the NAS any more: a row removal is a quiet no-op, not a 404
    await expect(jan.removeTitle('movie', HARBOR, me, { forProfile: J.IDS.edison })).resolves.toMatchObject({ removed: 0 });
    // the ledger keeps everyone's place
    expect(catalog.state.ledger.get(MIA, `movie:tmdb:${HARBOR}`)).toMatchObject({ positionSec: 1200 });
  });
  it('DELETE /api/continue offloads after the undo window; Undo inside it keeps the file', async () => {
    const was = process.env.OFFLOAD_GRACE_SEC;
    try {
      process.env.OFFLOAD_GRACE_SEC = '0.3';
      catalog.state.ledger.record(MIA, { key: `movie:tmdb:${HARBOR}`, kind: 'movie', tmdb: HARBOR, title: 'Quiet Harbor', durationSec: 6000, positionSec: 6000, played: true, at: Date.now(), source: 'report' });
      arrs.state.movies.push(fakeArrMovie(63, HARBOR, 'Quiet Harbor', Date.now() - HOUR, 4e9));
      const n = arrs.calls.length;
      expect((await app.inject({ method: 'DELETE', url: `/api/continue/tmdb-movie-${HARBOR}`, headers: H() })).statusCode).toBe(204);
      expect((await app.inject({ method: 'POST', url: '/api/continue/restore', headers: H(), payload: { titleIds: [`tmdb-movie-${HARBOR}`] } })).statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 700));
      expect(writes(n).filter((w) => w.includes('/movie/63'))).toEqual([]);
      expect((await app.inject({ method: 'DELETE', url: `/api/continue/tmdb-movie-${HARBOR}`, headers: H() })).statusCode).toBe(204);
      for (let i = 0; i < 40 && arrs.state.movies.some((m) => m.id === 63); i++) await new Promise((r) => setTimeout(r, 100));
      expect(writes(n).filter((w) => w.includes('/movie/63'))).toEqual(['radarr DELETE /api/v3/movie/63?deleteFiles=true&addImportExclusion=false']);
      // the audit line is written after the arr's DELETE answers: wait for it too (a slow CI runner checked it a tick too early)
      for (let i = 0; i < 40 && !audit('row.offload').some((a) => a.target === `tmdb-movie-${HARBOR}`); i++) await new Promise((r) => setTimeout(r, 50));
      expect(audit('row.offload').find((a) => a.target === `tmdb-movie-${HARBOR}`)).toMatchObject({ ok: true, detail: { removed: 1 } });
    } finally {
      if (was === undefined) delete process.env.OFFLOAD_GRACE_SEC;
      else process.env.OFFLOAD_GRACE_SEC = was;
    }
  });
});

describe('safety', () => {
  it('files outside the root folders (personal data, sports) are never touched', async () => {
    arrs.state.movies.push({ ...fakeArrMovie(31, 777001, 'Holiday Videos', Date.now() - 30 * DAY), path: '/media/photos/Holiday', movieFile: { id: 310, movieId: 31, path: '/media/photos/Holiday/v.mkv', relativePath: 'v.mkv', size: 1, dateAdded: new Date(Date.now() - 30 * DAY).toISOString() } });
    fakeArrSeries(arrs.state, 41, 777002, 777002, 'Match', 1, Date.now() - 30 * DAY);
    arrs.state.series[0].path = '/media/sports/Match';
    const st = await status();
    expect(st.plan).toEqual([]);
    expect(st.skipped).toBe(2);
    const n = arrs.calls.length;
    await run();
    expect(writes(n)).toEqual([]);
    arrs.state.movies = [];
    arrs.state.series = [];
  });

  // Edison, 8 Dec 2026: nothing that is playing or downloading right now leaves, whatever the clock says (a device download pulls the stream
  // without reporting a position; a play that just began has none yet)
  it('a title being played or downloaded right now is kept, even when its time is up; once it stops, it goes', async () => {
    arrs.state.movies.push(fakeArrMovie(52, 900001, 'The Long Meridian', Date.now() - 30 * DAY));
    const pr = await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: H(), payload: { caps: { h264: true, aac: true } } });
    expect(pr.statusCode, pr.body).toBe(200);
    const s = pr.json() as PlaybackSession;
    expect((await app.inject({ method: 'GET', url: s.url })).statusCode).toBe(200); // the stream proxy sees bytes for this play
    offset(4 * DAY); // its last play (30 min in, from Jellyfin) is past the idle window
    expect((await status()).plan).toEqual([expect.objectContaining({ titleId: 'tmdb-movie-900001', reason: 'idle' })]);
    let n = arrs.calls.length;
    const r = await run();
    expect(r.actions.filter((x) => x.action !== 'clear-request')).toEqual([expect.objectContaining({ title: 'The Long Meridian', reason: 'kept: someone is watching it' })]);
    expect(writes(n)).toEqual([]);
    expect(audit('janitor.keep-guard')[0]).toMatchObject({ target: 'tmdb-movie-900001', detail: expect.objectContaining({ ledger: 'playing' }) });
    // the play stops: the next run removes it
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: H(), payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 0, event: 'stop' } });
    n = arrs.calls.length;
    await run();
    expect(writes(n)).toEqual(['radarr DELETE /api/v3/movie/52?deleteFiles=true&addImportExclusion=false']);
    arrs.state.movies = [];
    offset(0);
  });

  it('Jellyfin unreachable: nothing is deleted that run (held, audited as dry)', async () => {
    arrs.state.movies.push(fakeArrMovie(51, 777003, 'Old Film', Date.now() - 30 * DAY));
    const listUsers = catalog.jf.listUsers;
    catalog.jf.listUsers = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const n = arrs.calls.length;
    const r = await run();
    catalog.jf.listUsers = listUsers;
    expect(r.held).toMatch(/Jellyfin/);
    expect(r.done).toBe(0);
    expect(writes(n)).toEqual([]);
    arrs.state.movies = [];
  });

  it('"Clean up now" is rate-limited (a few a minute)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await app.inject({ method: 'POST', url: '/api/admin/janitor/run', headers: H() })).statusCode);
    expect(codes).toContain(429);
  });
});

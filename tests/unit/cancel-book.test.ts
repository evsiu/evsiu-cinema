// Leaving the Preparing screen while the next copy is being searched, then pressing Play again (1 Jan 2027, Dexter S1E1): the cancelled
// search grabbed a good copy, the cancel threw it away, and the next Play waited for that copy and started nothing.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CancelBook, cancelKeysOf } from '../../server/src/pipeline/cancel-book';
import { EpisodeGetter } from '../../server/src/pipeline/episodeget';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { PROWLARR, RADARR, SONARR, World } from '../pipeline/world';

const KEY = 'tmdb-tv-1405|now|tmdbep-1405-1-1';
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('CancelBook', () => {
  function book() {
    let now = 1_000;
    const naps: (() => void)[] = [];
    const b = new CancelBook(() => now, () => new Promise((r) => naps.push(r)), { sweeps: 3, everyMs: 4_000, waitMs: 5_000 });
    return { b, naps, set: (t: number) => { now = t; } };
  }
  it('names an episode, its season and its show; a film is only itself', () => {
    expect(cancelKeysOf(KEY)).toEqual(['ep:1405:1:1', 'season:1405:1', 'series:1405']);
    expect(cancelKeysOf('tmdb-movie-603|now|')).toEqual(['movie:603']);
    expect(cancelKeysOf('tmdb-movie-603')).not.toContain('movie:60');
  });
  it('ends what began before it, not another episode and not what is asked for later', async () => {
    const { b } = book();
    await b.cancel('ep:1405:1:1', async () => 1);
    expect(b.cancelledSince(KEY, 900)).toBe(true);
    expect(b.cancelledSince(KEY, 1_001)).toBe(false);
    expect(b.cancelledSince('tmdb-tv-1405|now|tmdbep-1405-1-2', 900)).toBe(false);
    await b.asked(['ep:1405:1:1']);
    expect(b.cancelledSince(KEY, 900)).toBe(false);
  });
  it('repeats until the item is asked for again', async () => {
    const { b, naps } = book();
    let runs = 0;
    await b.cancel('movie:603', async () => { runs++; });
    naps.shift()!(); await flush();
    expect(runs).toBe(2);
    await b.asked(['movie:603']);
    naps.shift()!(); await flush();
    expect(runs).toBe(2);
    expect(naps).toHaveLength(0);
  });
  it('a new request waits for a clean-up that is half way', async () => {
    const { b } = book();
    let done = () => undefined as void;
    const c = b.cancel('movie:603', () => new Promise<void>((r) => { done = r; }));
    let asked = false;
    const a = b.asked(['movie:603']).then(() => { asked = true; });
    await flush();
    expect(asked).toBe(false);
    done();
    await Promise.all([a, c]);
    expect(asked).toBe(true);
  });
  it('a cancel that failed cancelled nothing', async () => {
    const { b } = book();
    await expect(b.cancel('movie:603', async () => { throw new Error('down'); })).rejects.toThrow('down');
    expect(b.cancelledSince('tmdb-movie-603|now|', 0)).toBe(false);
  });
});

describe('a search that is cancelled while it checks copies', () => {
  let w: World;
  beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); });
  afterEach(async () => { await w.stop(); });
  const FILM: PrefilterRequest = { kind: 'radarr', app: 'radarr', e: RADARR, itemId: 55, label: 'Film', noteKey: 'tmdb-movie-5|now|', ids: { tmdbId: 5, title: 'Old Film', year: 1952 } };
  /** `during` runs once the copies were checked, just before the grab */
  function make(b: CancelBook, during: () => Promise<unknown>) {
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl });
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const { triage } = w.triage();
    const select = triage.select.bind(triage);
    let once = false;
    triage.select = async (...a) => { const r = await select(...a); if (!once) { once = true; await during(); } return r; };
    return new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, search: hedge.hook(), cancelledSince: (k, at) => b.cancelledSince(k, at) });
  }
  const never = () => new Promise<void>(() => undefined);

  it('grabs nothing, and tells its caller not to search either', async () => {
    const b = new CancelBook(Date.now, never);
    w.add(55, { title: 'Old.Film.1952.2160p.WEB-DL-A' });
    const pf = make(b, () => b.cancel('movie:5', async () => 1));
    expect(await pf.searchAndGrab(FILM)).toMatchObject({ handled: true, cancelled: true });
    expect(w.grabbed).toHaveLength(0);
  });
  it('the same for the next-copy search after a failed copy', async () => {
    const b = new CancelBook(Date.now, never);
    w.add(55, { title: 'Old.Film.1952.2160p.WEB-DL-A' });
    const pf = make(b, () => b.cancel('movie:5', async () => 1));
    pf.remember(FILM);
    expect(await pf.failover(FILM.noteKey!)).toMatchObject({ grabbed: false });
    expect(w.grabbed).toHaveLength(0);
  });
  it('asked for again meanwhile: the search goes on and grabs once', async () => {
    const b = new CancelBook(Date.now, never);
    w.add(55, { title: 'Old.Film.1952.2160p.WEB-DL-A' });
    let second: Promise<unknown> | undefined;
    const pf: ReleasePrefilter = make(b, async () => { await b.cancel('movie:5', async () => 1); await b.asked(['movie:5']); second = pf.searchAndGrab(FILM); });
    expect((await pf.searchAndGrab(FILM)).action).toBe('grabbed');
    await second;
    expect(w.grabbed).toHaveLength(1);
  });
  it('a copy the cancel threw away can be taken again at once', async () => {
    const b = new CancelBook(Date.now, never);
    w.add(55, { title: 'Old.Film.1952.2160p.WEB-DL-A' });
    const pf = make(b, async () => undefined);
    expect((await pf.searchAndGrab(FILM)).action).toBe('grabbed');
    pf.forgetGrabs('radarr:radarr:55');
    expect((await pf.searchAndGrab(FILM)).action).toBe('grabbed');
    expect(w.grabbed).toHaveLength(2);
  });
});

describe('Play again after a cancel (EpisodeGetter)', () => {
  function world(o: { removable: boolean }) {
    let searches = 0;
    const queue = [{ id: 31, episodeId: 891, downloadId: 'NZO_1' }];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const m = init?.method ?? 'GET';
      const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
      if (u.pathname === '/api/v3/series') return j([{ id: 12, tvdbId: 99, seriesType: 'standard' }]);
      if (u.pathname === '/api/v3/series/12') return j({ id: 12, monitored: true });
      if (u.pathname === '/api/v3/episode') return j([{ id: 891, seriesId: 12, seasonNumber: 1, episodeNumber: 1, monitored: true, hasFile: false, airDateUtc: '2006-10-01T00:00:00Z' }]);
      if (u.pathname === '/api/v3/queue') return j({ records: queue });
      if (u.pathname === '/api/v3/queue/31' && m === 'DELETE') { if (!o.removable) return j({}, 500); queue.length = 0; return j({}); }
      if (u.pathname === '/api/v3/history/series') return j([{ episodeId: 891, eventType: 'grabbed', date: new Date(Date.now() - 20_000).toISOString(), downloadId: 'NZO_1' }]);
      if (u.pathname === '/api/v3/command' && m === 'POST') { searches++; return j({}); }
      return j([]);
    }) as unknown as typeof fetch;
    return { g: new EpisodeGetter({ now: SONARR }, fetchImpl, async () => undefined), queue, searches: () => searches };
  }
  it('searches anew when the cancel threw the copy away', async () => {
    const w = world({ removable: true });
    await w.g.cancelEpisode(99, 1, 1, { deleteFile: true });
    expect((await w.g.getEpisode(99, 1, 1)).inFlight).toBeUndefined();
    expect(w.searches()).toBe(1);
  });
  it('the same when only the download client had it', async () => {
    const w = world({ removable: true });
    w.queue.length = 0;
    const r = await w.g.cancelEpisode(99, 1, 1, { deleteFile: true });
    expect((await w.g.getEpisode(99, 1, 1)).inFlight).toBe(true); // not known to be gone: still on its way
    w.g.thrown.throw(r.downloadIds);
    expect((await w.g.getEpisode(99, 1, 1)).inFlight).toBeUndefined();
  });
  it('still waits for a copy that could not be removed', async () => {
    const w = world({ removable: false });
    await w.g.cancelEpisode(99, 1, 1, { deleteFile: true });
    expect((await w.g.getEpisode(99, 1, 1)).inFlight).toBe(true);
    expect(w.searches()).toBe(0);
  });
});

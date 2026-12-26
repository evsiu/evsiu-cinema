import { describe, expect, it } from 'vitest';
import { EpisodeGetter, resolveEpisode, type SonarrEpisode } from '../../server/src/pipeline/episodeget';
import { EpisodeOrder, mayRun, tmdbPlace, type TmdbPlace } from '../../server/src/pipeline/episode-order';

/** a place in TMDB's order that is only a count (no running numbers) */
const nth = (absolute: number): TmdbPlace => ({ absolute, running: false, inSeason: absolute });
const E = { url: 'http://sonarr', apiKey: 'k' };
const ep = (id: number, s: number, n: number, abs?: number, extra: Partial<SonarrEpisode> = {}): SonarrEpisode => ({ id, seriesId: 1, seasonNumber: s, episodeNumber: n, monitored: false, hasFile: false, absoluteEpisodeNumber: abs ?? null, ...extra });

interface World { series: Record<string, unknown>[]; lookup: Record<string, unknown>[]; episodes: SonarrEpisode[]; queue?: Record<string, unknown>[] }
function fake(w: World) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}${u.search}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/series' && m === 'GET') return j(w.series);
    if (u.pathname === '/api/v3/series/lookup') return j(w.lookup);
    const one = /^\/api\/v3\/series\/(\d+)$/.exec(u.pathname);
    if (one) {
      const row = w.series.find((x) => x.id === Number(one[1]));
      if (m === 'PUT') Object.assign(row ?? {}, JSON.parse(String(init!.body)));
      return j(row ?? {});
    }
    if (u.pathname === '/api/v3/series' && m === 'POST') {
      const b = JSON.parse(String(init!.body));
      w.series.push({ ...b, id: 1 });
      return j({ ...b, id: 1 });
    }
    const oneEp = /^\/api\/v3\/episode\/(\d+)$/.exec(u.pathname);
    if (oneEp && m === 'GET') return j(w.episodes.find((x) => x.id === Number(oneEp[1])) ?? {});
    if (u.pathname === '/api/v3/queue') return j({ records: w.queue ?? [] });
    if (u.pathname === '/api/v3/qualityprofile') return j([{ id: 4, name: 'WEB-1080p' }]);
    if (u.pathname === '/api/v3/rootfolder') return j([{ path: '/tv' }]);
    if (u.pathname === '/api/v3/episode') {
      const sn = u.searchParams.get('seasonNumber');
      return j(w.episodes.filter((x) => sn === null || x.seasonNumber === Number(sn)));
    }
    return j({});
  }) as unknown as typeof fetch;
  return { calls, g: new EpisodeGetter({ now: E }, fetchImpl, async () => undefined) };
}

describe('episode resolution: anime and foreign titles', () => {
  it('resolveEpisode: exact pair wins; anime falls back to a unique absolute number; never for standard series or specials', () => {
    const eps = [ep(1, 1, 1, 1), ep(2, 2, 1, 13), ep(3, 0, 1, 13)];
    expect(resolveEpisode(eps, 1, 1, false)?.id).toBe(1);
    expect(resolveEpisode(eps, 1, 13, true, nth(13))?.id).toBe(2); // TMDB: S1E13, TVDB: S2E1
    expect(resolveEpisode(eps, 1, 13, false, nth(13))).toBeUndefined();
    expect(resolveEpisode(eps, 0, 5, true, nth(13))).toBeUndefined();
    expect(resolveEpisode([ep(1, 2, 1, 13), ep(2, 3, 1, 13)], 1, 13, true, nth(13))).toBeUndefined(); // ambiguous: nothing guessed
  });

  it('anime: TMDB S1E13 is TVDB S2E1 in Sonarr, found by absolute number and only that episode is monitored', async () => {
    const w: World = { series: [{ id: 1, tvdbId: 100, seriesType: 'anime', title: 'Shingeki' }], lookup: [], episodes: [ep(10, 1, 12, 12), ep(11, 2, 1, 13), ep(12, 2, 2, 14)] };
    const { g, calls } = fake(w);
    const r = await g.getEpisode(100, 1, 13, nth(13));
    expect(r.episodeId).toBe(11);
    expect(calls).toContain('PUT /api/v3/episode/monitor');
  });

  it('without an absolute number (or a non-anime series) a miss is still a 404', async () => {
    const w: World = { series: [{ id: 1, tvdbId: 100, seriesType: 'anime' }, { id: 2, tvdbId: 200, seriesType: 'standard' }], lookup: [], episodes: [ep(11, 2, 1, 13)] };
    const { g } = fake(w);
    await expect(g.getEpisode(100, 1, 13)).rejects.toMatchObject({ status: 404 });
    await expect(g.getEpisode(200, 1, 13, nth(13))).rejects.toMatchObject({ status: 404 });
  });

  it('a series Sonarr left unmonitored is switched on before the push / search (9 Dec, Frieren: "Series is not monitored" refused the known-good release)', async () => {
    const w: World = { series: [{ id: 1, tvdbId: 100, seriesType: 'anime', monitored: false, monitorNewItems: 'none', seasons: [{ seasonNumber: 1, monitored: false }] }], lookup: [], episodes: [ep(10, 1, 1, 1)] };
    const { g, calls } = fake(w);
    await g.getEpisode(100, 1, 1, nth(1));
    expect(calls).toContain('PUT /api/v3/series/1');
    expect(w.series[0]).toMatchObject({ monitored: true, monitorNewItems: 'none', seasons: [{ seasonNumber: 1, monitored: false }] });
    // the PUT comes before the search
    expect(calls.indexOf('PUT /api/v3/series/1')).toBeLessThan(calls.findIndex((c) => c.startsWith('POST /api/v3/command')));
    // already monitored: no write
    const w2: World = { series: [{ id: 1, tvdbId: 100, monitored: true }], lookup: [], episodes: [ep(10, 1, 1)] };
    const f2 = fake(w2);
    await f2.g.getEpisode(100, 1, 1);
    expect(f2.calls).not.toContain('PUT /api/v3/series/1');
  });

  it('a standard series is unchanged: exact season/episode, one episode query', async () => {
    const w: World = { series: [{ id: 1, tvdbId: 100, seriesType: 'standard' }], lookup: [], episodes: [ep(10, 1, 2)] };
    const { g, calls } = fake(w);
    expect((await g.getEpisode(100, 1, 2, nth(2))).episodeId).toBe(10);
    expect(calls.filter((c) => c.startsWith('GET /api/v3/episode'))).toHaveLength(1);
  });

  it('adding a series takes the lookup result with the same TVDB id, never a similarly titled first result', async () => {
    const w: World = {
      series: [],
      lookup: [{ title: 'Death Note (2017)', tvdbId: 999, seasons: [] }, { title: '死亡笔记', tvdbId: 100, seriesType: 'anime', seasons: [{ seasonNumber: 1, monitored: true }] }],
      episodes: [ep(10, 1, 1, 1)],
    };
    const { g } = fake(w);
    const r = await g.getEpisode(100, 1, 1);
    expect(r.added).toBe(true);
    expect(w.series[0]).toMatchObject({ tvdbId: 100 });
  });

  it('adding a series: a lookup with no exact TVDB match fails with 404 instead of adding another show', async () => {
    const w: World = { series: [], lookup: [{ title: 'Similar Title', tvdbId: 5 }], episodes: [] };
    const { g, calls } = fake(w);
    await expect(g.getEpisode(100, 1, 1)).rejects.toMatchObject({ status: 404 });
    expect(calls.some((c) => c.startsWith('POST /api/v3/series'))).toBe(false);
  });

  it('series(): a Sonarr list that ignores the tvdbId filter still yields only the matching series (foreign title differs from TMDB name)', async () => {
    const w: World = { series: [{ id: 7, tvdbId: 1, title: 'Other' }, { id: 8, tvdbId: 100, title: 'Original-language title' }], lookup: [], episodes: [] };
    expect((await fake(w).g.series(100))?.id).toBe(8);
  });

  it('episodeStates: anime series also expose abs:N keys; standard series do not', async () => {
    const eps = [ep(11, 2, 1, 13, { monitored: true }), ep(5, 0, 1, 13)];
    const a = await fake({ series: [{ id: 1, tvdbId: 100, seriesType: 'anime' }], lookup: [], episodes: eps }).g.episodeStates(100);
    expect(a.get('abs:13')?.ep.id).toBe(11);
    expect(a.get('abs:13')?.state).toBe('searching');
    const b = await fake({ series: [{ id: 1, tvdbId: 100, seriesType: 'standard' }], lookup: [], episodes: eps }).g.episodeStates(100);
    expect([...b.keys()].some((k) => k.startsWith('abs:'))).toBe(false);
  });
});

describe('researchEpisode: the re-search of an episode stuck in Searching uses the checked pick (11 Dec 2026)', () => {
  const PAST = '2026-01-01T00:00:00Z';
  const world = (over: Partial<SonarrEpisode> = {}, queue: Record<string, unknown>[] = []): World => ({ series: [{ id: 1, tvdbId: 100, tmdbId: 1396, title: 'Breaking Bad', seriesType: 'standard' }], lookup: [], episodes: [ep(11, 1, 2, undefined, { monitored: true, airDateUtc: PAST, ...over })], queue });
  const stub = (handled: boolean) => {
    const seen: Record<string, unknown>[] = [];
    return { seen, pf: { enabled: true, searchAndGrab: async (req: Record<string, unknown>) => (seen.push(req), { handled, action: handled ? 'grabbed' : 'fallback', reason: handled ? 'verified' : 'nothing usable' }) } };
  };
  const key = (tmdb: number | undefined, s: number, e: number) => `tmdb-tv-${tmdb}|now|tmdbep-${tmdb}-${s}-${e}`;

  it('our pick grabs: no EpisodeSearch, the request carries the Preparing key so a failed copy can fail over', async () => {
    const { g, calls } = fake(world());
    const { pf, seen } = stub(true);
    g.prefilter = pf as never;
    const r = await g.researchEpisode(1, 11, key);
    expect(r).toMatchObject({ searched: true, tmdbId: 1396, season: 1, episode: 2, noteKey: 'tmdb-tv-1396|now|tmdbep-1396-1-2' });
    expect(seen[0]).toMatchObject({ kind: 'sonarr', itemId: 11, seriesId: 1, season: 1, episode: 2, noteKey: 'tmdb-tv-1396|now|tmdbep-1396-1-2' });
    expect(calls.filter((c) => c.startsWith('POST /api/v3/command'))).toEqual([]);
  });

  it('our pick does not handle it: Sonarr\'s own search runs for that one episode', async () => {
    const { g, calls } = fake(world());
    g.prefilter = stub(false).pf as never;
    expect((await g.researchEpisode(1, 11, key)).searched).toBe(true);
    expect(calls.filter((c) => c.startsWith('POST /api/v3/command'))).toHaveLength(1);
  });

  it('nothing is searched for an episode that has its file, is not wanted, has not aired, or has a copy on its way', async () => {
    for (const [w, why] of [[world({ hasFile: true }), 'has its file'], [world({ monitored: false }), 'not wanted'], [world({ airDateUtc: '2099-01-01T00:00:00Z' }), 'not aired yet'], [world({}, [{ episodeId: 11, seriesId: 1, status: 'downloading' }]), 'a copy is on its way']] as const) {
      const { g, calls } = fake(w as World);
      const { pf, seen } = stub(true);
      g.prefilter = pf as never;
      expect(await g.researchEpisode(1, 11, key)).toMatchObject({ searched: false, reason: why });
      expect(seen).toHaveLength(0);
      expect(calls.filter((c) => c.startsWith('POST'))).toEqual([]);
    }
  });
});

describe('TMDB numbers that run on across seasons (26 Dec 2026: Naruto Shippuden S4E74 fetched the 145th episode and never became Ready)', () => {
  // TMDB's season sizes; its season 4 is E72-E88. TheTVDB calls E74 S4E3.
  const sizes = [0, 32, 21, 18, 17, 24, 31].map((episodeCount, seasonNumber) => ({ seasonNumber, episodeCount }));
  const tvdb = sizes.flatMap((x) => Array.from({ length: x.episodeCount }, (_, i) => [x.seasonNumber, i + 1] as const)).map(([s, e], i) => ep(i + 1, s, e, i + 1));

  it('S4E74 is the 74th episode, S4E3 in the library; the first, the last and every season after it too', () => {
    const at = (s: number, e: number, first: number) => { const x = resolveEpisode(tvdb, s, e, true, tmdbPlace(sizes, s, e, first))!; return `${x.seasonNumber}:${x.episodeNumber}`; };
    expect(at(4, 74, 72)).toBe('4:3');
    expect(at(4, 72, 72)).toBe('4:1');
    expect(at(4, 88, 72)).toBe('4:17');
    expect(at(5, 89, 89)).toBe('5:1');
    // the number also exists inside TheTVDB's season: still the running one
    const short = [{ seasonNumber: 1, episodeCount: 8 }, { seasonNumber: 2, episodeCount: 22 }];
    const eps = [...Array.from({ length: 8 }, (_, i) => ep(i + 1, 1, i + 1, i + 1)), ...Array.from({ length: 22 }, (_, i) => ep(i + 9, 2, i + 1, i + 9))];
    expect(resolveEpisode(eps, 2, 9, true, tmdbPlace(short, 2, 9, 9))).toMatchObject({ seasonNumber: 2, episodeNumber: 1 });
  });

  it('without absolute numbers in Sonarr the place in the season decides, whatever the show’s type', () => {
    const bare = tvdb.map((x) => ({ ...x, absoluteEpisodeNumber: null }));
    expect(resolveEpisode(bare, 4, 74, false, tmdbPlace(sizes, 4, 74, 72))).toMatchObject({ seasonNumber: 4, episodeNumber: 3 });
  });

  it('an ordinary show is never taken for a running one: a long season after a short one starts at 1', () => {
    const s = [{ seasonNumber: 1, episodeCount: 8 }, { seasonNumber: 2, episodeCount: 22 }];
    expect(mayRun(s, 2, 5)).toBe(false); // not even its season list is read
    expect(tmdbPlace(s, 2, 9, 1)).toEqual({ absolute: 17, running: false, inSeason: 9 });
    expect(tmdbPlace(s, 2, 9)).toMatchObject({ running: false }); // the list could not be read
  });

  it('EpisodeOrder: both ways, survives a restart, unknown pairs stay themselves, a corrected pair is dropped', () => {
    const kv = new Map<string, string>();
    const store = { load: () => [...kv].map(([key, value]) => ({ key, value })), save: (k: string, v: string) => void kv.set(k, v) };
    new EpisodeOrder(store).learn(31910, [{ tmdb: { season: 4, episode: 74 }, library: { season: 4, episode: 3 } }, { tmdb: { season: 1, episode: 1 }, library: { season: 1, episode: 1 } }]);
    const o = new EpisodeOrder(store);
    expect(o.toLibrary(31910, { season: 4, episode: 74 })).toEqual({ season: 4, episode: 3 });
    expect(o.toTmdb(31910, { season: 4, episode: 3 })).toEqual({ season: 4, episode: 74 });
    expect(o.toLibrary(1, { season: 4, episode: 74 })).toEqual({ season: 4, episode: 74 });
    expect(o.knows(31910, { season: 1, episode: 1 })).toBe(false);
    o.learn(31910, [{ tmdb: { season: 4, episode: 74 }, library: { season: 4, episode: 74 } }]);
    expect(o.toTmdb(31910, { season: 4, episode: 3 })).toEqual({ season: 4, episode: 3 });
  });
});

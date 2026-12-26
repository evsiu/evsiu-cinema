// Not released yet: a title nobody can have must never spend indexer budget, never be blocklisted / flagged, and is searched once it can exist
import { describe, expect, it } from 'vitest';
import { EpisodeGetter } from '../../server/src/pipeline/episodeget';
import { Findable } from '../../server/src/catalog/findable';
import { budgetConfigFromEnv, SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { Researcher, type ResearchConfig } from '../../server/src/pipeline/research';
import { WantedList, WantedSweeper, wantedConfigFromEnv, type WantedConfig } from '../../server/src/pipeline/wanted';
import { isNotReleased, stageFromArr, withStage, type ArrSnapshot } from '../../shared/prepare-stage';
import { airsLaterToday, episodeGate, formatReleaseDate, movieGate, notReleasedMessage, tmdbDateGate, tmdbHomeGate } from '../../shared/release-gate';
import type { PrepareEvent } from '../../shared/types';

const NOW = Date.parse('2026-11-02T12:00:00Z');
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const snap = (o: Partial<ArrSnapshot> = {}): ArrSnapshot => ({ app: 'radarr', known: true, queue: [], history: [], health: [], now: NOW, ...o });

describe('release gate', () => {
  it('Radarr isAvailable=false is unreleased; the date is the one that makes it available', () => {
    expect(movieGate({ isAvailable: false, minimumAvailability: 'released', inCinemas: day(-30), digitalRelease: day(20), physicalRelease: day(40) }, NOW)).toEqual({ unreleased: true, date: day(20).slice(0, 10) });
    expect(movieGate({ isAvailable: false, minimumAvailability: 'inCinemas', inCinemas: day(5) }, NOW)).toEqual({ unreleased: true, date: day(95).slice(0, 10) });
    expect(movieGate({ isAvailable: false }, NOW)).toEqual({ unreleased: true, date: undefined });
  });
  it('a film still in cinemas is unreleased whatever the server\'s own availability setting says (Doomsday, 26 Dec 2026)', () => {
    for (const minimumAvailability of ['announced', 'inCinemas', 'released', undefined]) {
      expect(movieGate({ isAvailable: true, minimumAvailability, inCinemas: day(-10) }, NOW)).toEqual({ unreleased: true, date: day(80).slice(0, 10) });
      expect(movieGate({ isAvailable: true, minimumAvailability, inCinemas: day(-10), digitalRelease: day(20) }, NOW)).toEqual({ unreleased: true, date: day(20).slice(0, 10) });
      expect(movieGate({ isAvailable: true, minimumAvailability, inCinemas: day(-50), digitalRelease: day(-1) }, NOW).unreleased).toBe(false);
    }
    expect(movieGate({ isAvailable: true, status: 'announced' }, NOW).unreleased).toBe(true);
  });
  it('the same rule from TMDB\'s release list, for a film Radarr does not know', () => {
    const rel = (...x: [number, number][]) => ({ results: [{ release_dates: x.map(([type, d]) => ({ type, release_date: day(d) })) }] });
    expect(tmdbHomeGate(day(-10), rel([3, -10]), NOW)).toEqual({ unreleased: true, date: day(80).slice(0, 10) });
    expect(tmdbHomeGate(day(-12), rel([1, -12], [3, -10], [4, 30]), NOW)).toEqual({ unreleased: true, date: day(30).slice(0, 10) });
    expect(tmdbHomeGate(day(-10), rel([3, -10], [4, -1]), NOW).unreleased).toBe(false);
    expect(tmdbHomeGate(day(-2), rel([6, -2]), NOW).unreleased).toBe(false); // a TV film
    expect(tmdbHomeGate(day(-9000), rel([3, -9000]), NOW).unreleased).toBe(false); // an old film without a listed home release
    expect(tmdbHomeGate(day(-10), undefined, NOW).unreleased).toBe(true); // nothing but a recent date: as likely the cinema date
    expect(tmdbHomeGate(day(-200), undefined, NOW).unreleased).toBe(false);
    expect(tmdbHomeGate(day(10), undefined, NOW).unreleased).toBe(true);
  });
  it('a file, or a missing row is never unreleased', () => {
    expect(movieGate({ isAvailable: false, hasFile: true }, NOW).unreleased).toBe(false);
    expect(movieGate(undefined, NOW).unreleased).toBe(false);
  });
  it('without isAvailable the dates decide', () => {
    expect(movieGate({ minimumAvailability: 'released', inCinemas: day(-10) }, NOW)).toMatchObject({ unreleased: true }); // cinema-only: web release is ~90 days after
    expect(movieGate({ minimumAvailability: 'released', inCinemas: day(-100) }, NOW).unreleased).toBe(false);
    expect(movieGate({ minimumAvailability: 'released', digitalRelease: day(-1) }, NOW).unreleased).toBe(false);
    expect(movieGate({ minimumAvailability: 'inCinemas', inCinemas: day(3) }, NOW).unreleased).toBe(true);
  });
  it('episodes: a future airDateUtc without a file', () => {
    expect(episodeGate({ airDateUtc: day(3) }, NOW)).toEqual({ unreleased: true, date: day(3).slice(0, 10) });
    expect(episodeGate({ airDateUtc: day(-1) }, NOW).unreleased).toBe(false);
    expect(episodeGate({ airDateUtc: day(3), hasFile: true }, NOW).unreleased).toBe(false);
    expect(episodeGate({}, NOW).unreleased).toBe(false);
    expect(tmdbDateGate('2026-12-01', NOW).unreleased).toBe(true);
    expect(tmdbDateGate('2026-01-01', NOW).unreleased).toBe(false);
  });
  it('episodes: the air DAY decides, not the series\' usual hour, and the day shown is the air date (Harry Potter, 25 Dec 2026)', () => {
    // out at 3 AM ET on the 25th; Sonarr adds HBO's usual 8 PM ET, which is the 26th in UTC
    const hp = { airDate: '2026-12-25', airDateUtc: '2026-12-26T01:00:00Z' };
    const at = Date.parse('2026-12-25T22:57:00Z');
    expect(episodeGate(hp, at)).toEqual({ unreleased: false });
    expect(airsLaterToday(hp, at)).toBe(true);
    expect(airsLaterToday(hp, Date.parse('2026-12-26T01:00:01Z'))).toBe(false);
    expect(airsLaterToday({ ...hp, hasFile: true }, at)).toBe(false);
    // the days before: not out, and the date is the 25th, never the 26th
    expect(episodeGate(hp, Date.parse('2026-12-24T12:00:00Z'))).toEqual({ unreleased: true, date: '2026-12-25' });
    expect(airsLaterToday(hp, Date.parse('2026-12-24T12:00:00Z'))).toBe(false);
    // the same answer as the title page, on every hour around the day
    for (let h = 0; h < 72; h++) {
      const t = Date.parse('2026-12-24T00:00:00Z') + h * 3_600_000;
      expect(episodeGate(hp, t)).toEqual(tmdbDateGate('2026-12-25', t));
    }
    // east of UTC the hour comes before the day does: whichever is first
    expect(episodeGate({ airDate: '2026-12-26', airDateUtc: '2026-12-25T15:00:00Z' }, Date.parse('2026-12-25T16:00:00Z')).unreleased).toBe(false);
    expect(episodeGate({ airDate: '2026-12-26', airDateUtc: '2026-12-25T15:00:00Z' }, Date.parse('2026-12-25T14:00:00Z'))).toEqual({ unreleased: true, date: '2026-12-26' });
    expect(episodeGate({ airDate: '2026-12-26' }, Date.parse('2026-12-25T14:00:00Z')).unreleased).toBe(true);
  });
  it('message', () => {
    expect(formatReleaseDate('2026-11-20')).toBe('Nov 20, 2026');
    expect(notReleasedMessage('2026-11-20')).toBe('Not released yet — Nov 20, 2026');
    expect(notReleasedMessage()).toBe('Not released yet');
  });
});

describe('Prepare stage', () => {
  it('an unreleased movie with a finished empty search says "Not released yet — date", not "no release found"', () => {
    const st = stageFromArr(snap({ unreleased: { date: '2026-11-20' }, search: { name: 'MoviesSearch', status: 'completed', message: 'Completed search for 1 movies. 0 reports downloaded.', ended: new Date(NOW - 3_600_000).toISOString(), queued: new Date(NOW - 3_600_000).toISOString() } }))!;
    expect(st).toMatchObject({ stage: 'not-released', message: 'Not released yet — Nov 20, 2026', stalled: false });
    expect(isNotReleased(st.stage)).toBe(true);
  });
  it('beats "indexers down" and a failed copy, an episode with no search too; but a real download still speaks first', () => {
    expect(stageFromArr(snap({ unreleased: {}, health: [{ source: 'IndexerStatusCheck', type: 'error', message: 'x' }] }))!.stage).toBe('not-released');
    expect(stageFromArr(snap({ app: 'sonarr', episodeScoped: true, unreleased: { date: '2026-11-05' } }))!.message).toBe('Not released yet — Nov 5, 2026');
    expect(stageFromArr(snap({ unreleased: {}, queue: [{ status: 'downloading', trackedDownloadState: 'downloading', size: 100, sizeleft: 50 }] }))!.stage).toBe('downloading');
  });
  it('it is a searching-step overlay (never a failure) on the event', () => {
    const ev: PrepareEvent = { step: 'searching', progress: 0.18, message: 'Searching indexers' };
    const out = withStage(ev, stageFromArr(snap({ unreleased: { date: '2026-11-20' } })));
    expect(out).toMatchObject({ step: 'searching', stage: 'not-released', message: 'Not released yet — Nov 20, 2026' });
  });
});

const cfg: ResearchConfig = { radarr: { url: 'http://r', apiKey: 'k' }, sonarr: { url: 'http://s', apiKey: 'k' }, minGapMs: 600_000, maxTries: 3, windowMs: 86_400_000 };
function fakeArr(o: { movie?: Record<string, unknown>; episodes?: Record<string, unknown>[]; usenet?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}${init?.body ? ` ${init.body}` : ''}`);
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/health') return j([]);
    if (u.pathname === '/api/v3/indexer') return j([{ protocol: o.usenet === false ? 'torrent' : 'usenet', enableAutomaticSearch: true }]);
    if (u.pathname === '/api/v3/queue') return j({ records: [] });
    if (u.pathname === '/api/v3/movie') return j(o.movie ? [o.movie] : []);
    if (u.pathname === '/api/v3/episode') {
      const want = u.searchParams.getAll('episodeIds').map(Number);
      return j((o.episodes ?? []).filter((e) => !want.length || want.includes(e.id as number)));
    }
    return j({});
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const searches = (calls: string[]) => calls.filter((c) => c.startsWith('POST /api/v3/command'));
const mem = () => {
  const rows = new Map<string, { value: string; at: number }>();
  return { rows, load: () => [...rows].map(([key, v]) => ({ key, ...v })), save: (key: string, value: string, at: number) => void rows.set(key, { value, at }) };
};

describe('Researcher and unreleased titles', () => {
  it('an unreleased film: no search, no try, no budget, nothing blocklisted; it goes to the wanted list; polling costs no request for 5 minutes', async () => {
    let t = NOW;
    const budget = new SharedIndexerBudget({ now: () => t });
    const wanted = new WantedList(undefined, () => t);
    const f = fakeArr({ movie: { id: 7, tmdbId: 5, monitored: true, hasFile: false, isAvailable: false, minimumAvailability: 'released', digitalRelease: day(30) } });
    const r = new Researcher(cfg, f.fetchImpl, () => t, undefined, budget, wanted);
    for (let i = 0; i < 10; i++) expect(await r.movie(5)).toBe('not-released');
    expect(searches(f.calls)).toHaveLength(0);
    expect(f.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(0);
    expect(budget.stats().used).toBe(0);
    expect(r.peek('movie:5')).toBe('ok'); // no try reserved
    expect(f.calls.filter((c) => c.includes('/api/v3/movie'))).toHaveLength(1);
    expect(wanted.get('movie:5')).toMatchObject({ kind: 'movie', tmdbId: 5, arrId: 7, date: day(30).slice(0, 10) });
    // it is out now: the very next look searches (after the 5-minute memory)
    t += 6 * 60_000;
    const f2 = fakeArr({ movie: { id: 7, tmdbId: 5, monitored: true, hasFile: false, isAvailable: true } });
    const r2 = new Researcher(cfg, f2.fetchImpl, () => t, undefined, budget, wanted);
    expect(await r2.movie(5)).toBe('searched');
    expect(budget.stats().byConsumer.research).toBe(1);
  });
  it('episodes that have not aired are dropped from the search; the aired ones are still searched', async () => {
    const budget = new SharedIndexerBudget({ now: () => NOW });
    const wanted = new WantedList(undefined, () => NOW);
    const f = fakeArr({ episodes: [{ id: 1, monitored: true, airDateUtc: day(-1) }, { id: 2, monitored: true, airDateUtc: day(6) }] });
    const r = new Researcher(cfg, f.fetchImpl, () => NOW, undefined, budget, wanted);
    expect(await r.episodes(9, [1, 2])).toBe('searched');
    expect(searches(f.calls)).toEqual(['POST /api/v3/command {"name":"EpisodeSearch","episodeIds":[1]}']);
    expect(wanted.get('ep:2')).toMatchObject({ kind: 'episode', seriesId: 9, arrId: 2 });
  });
  it('only unaired episodes: no search, no try, no budget', async () => {
    const budget = new SharedIndexerBudget({ now: () => NOW });
    const f = fakeArr({ episodes: [{ id: 2, monitored: true, airDateUtc: day(6) }] });
    const r = new Researcher(cfg, f.fetchImpl, () => NOW, undefined, budget, new WantedList());
    expect(await r.episodes(9, [2])).toBe('not-released');
    expect(searches(f.calls)).toHaveLength(0);
    expect(budget.stats().used).toBe(0);
    expect(r.peek('series:9:2')).toBe('ok');
  });
  it('a released film behaves as before (isAvailable true)', async () => {
    const f = fakeArr({ movie: { id: 7, monitored: true, hasFile: false, isAvailable: true } });
    const r = new Researcher(cfg, f.fetchImpl, () => NOW, undefined, new SharedIndexerBudget({ now: () => NOW }));
    expect(await r.movie(5)).toBe('searched');
  });
});

describe('Findable and unreleased titles', () => {
  it('a title marked unreleased is shown, never asked, and a cached "nobody has it" is forgotten', async () => {
    let t = NOW;
    let asked = 0;
    const fetchImpl = (async (url: string) => {
      asked++;
      return new Response(url.includes('/indexer') ? '[]' : '[]', { status: 200 });
    }) as unknown as typeof fetch;
    const store = mem();
    store.save('movie:5', '0', NOW - 1000);
    const f = new Findable({ url: 'http://p', apiKey: 'k' }, fetchImpl, 8, () => t, store, new SharedIndexerBudget({ now: () => t }));
    f.markUnreleased('movie', 5, NOW + 86_400_000);
    expect(await f.check({ kind: 'movie', title: 'Dune 3', year: 2026, tmdbId: 5 })).toBeUndefined();
    expect(asked).toBe(0);
    const keep = await f.filter([{ id: 'tmdb-movie-5', kind: 'movie', title: 'Dune 3', tmdbId: 5, availability: { state: 'ondemand' } } as never]);
    expect(keep.has('tmdb-movie-5')).toBe(true);
    expect(asked).toBe(0);
    expect(store.rows.get('movie:5')?.at).toBe(0); // forgotten across a restart too
    t += 2 * 86_400_000; // the mark expires: asked again like any title
    expect(f.isUnreleased('movie:5')).toBe(false);
  });
});

describe('episode Get on an unaired episode', () => {
  it('monitors it, issues no EpisodeSearch, and says it is not released', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/series') return j([{ id: 3, tvdbId: 100 }]);
      if (u.pathname === '/api/v3/episode' && (init?.method ?? 'GET') === 'GET') return j([{ id: 31, seriesId: 3, seasonNumber: 1, episodeNumber: 4, monitored: false, hasFile: false, airDateUtc: new Date(Date.now() + 5 * 86_400_000).toISOString() }]);
      return j({});
    }) as unknown as typeof fetch;
    const g = new EpisodeGetter({ now: { url: 'http://s', apiKey: 'k' } }, fetchImpl);
    const r = await g.getEpisode(100, 1, 4);
    expect(r.unreleased).toBeTruthy();
    expect(calls).toContain('PUT /api/v3/episode/monitor');
    expect(calls).not.toContain('POST /api/v3/command');
    // an aired episode still searches
    const aired = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/series') return j([{ id: 3, tvdbId: 100 }]);
      if (u.pathname === '/api/v3/episode' && (init?.method ?? 'GET') === 'GET') return j([{ id: 31, seriesId: 3, seasonNumber: 1, episodeNumber: 4, monitored: true, hasFile: false, airDateUtc: new Date(Date.now() - 86_400_000).toISOString() }]);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      return j({});
    }) as unknown as typeof fetch;
    calls.length = 0;
    expect((await new EpisodeGetter({ now: { url: 'http://s', apiKey: 'k' } }, aired).getEpisode(100, 1, 4)).unreleased).toBeUndefined();
    expect(calls).toContain('POST /api/v3/command');
  });
});

describe('episode Get on the air day, before the series\' usual hour', () => {
  it('searches at once, and says it may land later today', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/series') return j([{ id: 62, tvdbId: 433637 }]);
      if (u.pathname === '/api/v3/episode' && (init?.method ?? 'GET') === 'GET') return j([{ id: 4376, seriesId: 62, seasonNumber: 1, episodeNumber: 1, monitored: true, hasFile: false, airDate: new Date().toISOString().slice(0, 10), airDateUtc: new Date(Date.now() + 2 * 3_600_000).toISOString() }]);
      return j({});
    }) as unknown as typeof fetch;
    const r = await new EpisodeGetter({ now: { url: 'http://s', apiKey: 'k' } }, fetchImpl).getEpisode(433637, 1, 1);
    expect(r.unreleased).toBeUndefined();
    expect(r.airsLater).toBe(true);
    expect(calls).toContain('POST /api/v3/command');
  });
});

describe('wanted sweeper', () => {
  const wcfg: WantedConfig = { enabled: true, maxPerDay: 10, spacingMs: 60_000, maxSearches: 5, checkEveryMs: 3_600_000 };
  function world(movies: Record<number, Record<string, unknown>>, health: unknown[] = []) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search}${init?.body ? ` ${init.body}` : ''}`);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/health') return j(health);
      if (u.pathname === '/api/v3/indexer') return j([{ protocol: 'usenet', enableAutomaticSearch: true }]);
      if (u.pathname === '/api/v3/movie') return j(movies[Number(u.searchParams.get('tmdbId'))] ? [movies[Number(u.searchParams.get('tmdbId'))]] : []);
      return j({});
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }
  const radarr = { name: 'radarr', kind: 'radarr' as const, e: { url: 'http://r', apiKey: 'k' } };
  const sonarr = { name: 'sonarr', kind: 'sonarr' as const, e: { url: 'http://s', apiKey: 'k' } };

  it('searches only what can exist now, at most 10 a day, spaced, through the shared budget; waits for unreleased; drops what has a file', async () => {
    let t = NOW;
    const movies: Record<number, Record<string, unknown>> = {};
    const list = new WantedList(undefined, () => t);
    movies[20] = { id: 120, tmdbId: 20, monitored: true, hasFile: false, isAvailable: false, digitalRelease: day(9) };
    list.note({ key: 'movie:20', kind: 'movie', tmdbId: 20, arrId: 120 });
    movies[21] = { id: 121, tmdbId: 21, monitored: true, hasFile: true, isAvailable: true };
    list.note({ key: 'movie:21', kind: 'movie', tmdbId: 21, arrId: 121 });
    movies[22] = { id: 122, tmdbId: 22, monitored: false, hasFile: false, isAvailable: true };
    list.note({ key: 'movie:22', kind: 'movie', tmdbId: 22, arrId: 122 });
    for (let i = 1; i <= 14; i++) {
      movies[i] = { id: 100 + i, tmdbId: i, monitored: true, hasFile: false, isAvailable: true };
      list.note({ key: `movie:${i}`, kind: 'movie', tmdbId: i, arrId: 100 + i });
    }
    const w = world(movies);
    const budget = new SharedIndexerBudget({ now: () => t });
    const sleeps: number[] = [];
    let last = 0;
    const sw = new WantedSweeper(wcfg, { list, radarr, sonarr, fetchImpl: w.fetchImpl, budget, now: () => t, sleep: async (ms) => void sleeps.push(ms), last: { get: () => last, set: (a) => void (last = a) } });
    const out = await sw.run();
    expect(out.searched).toHaveLength(10);
    expect(out.incomplete).toBe('daily cap');
    expect(searches(w.calls)).toHaveLength(10);
    expect(sleeps).toEqual(Array(9).fill(60_000));
    expect(budget.stats().byConsumer.research).toBe(10);
    expect(out.waiting).toContain('movie:20');
    expect(out.dropped.sort()).toEqual(['movie:21', 'movie:22']);
    expect(list.get('movie:21')).toBeUndefined();
    expect(last).toBe(0); // incomplete: retried within the hour
    // nothing is ever unmonitored, deleted or blocklisted
    expect(w.calls.filter((c) => /^(DELETE|PUT)/.test(c))).toHaveLength(0);
    // the next day the rest is searched (and the first ten are not searched again before their 23 h are up)
    t += 25 * 3_600_000;
    const out2 = await sw.run();
    expect(out2.searched.length).toBe(10);
    expect(out2.incomplete).toBe('daily cap');
  });
  it('maybeRun: once a day; a refused budget leaves the pass incomplete and spends nothing', async () => {
    let t = NOW;
    const list = new WantedList(undefined, () => t);
    list.note({ key: 'movie:1', kind: 'movie', tmdbId: 1, arrId: 101 });
    const w = world({ 1: { id: 101, tmdbId: 1, monitored: true, hasFile: false, isAvailable: true } });
    let cap = '0'; // the research share of the shared budget is used up
    const budget = new SharedIndexerBudget({ now: () => t, config: () => budgetConfigFromEnv({ INDEXER_CAP_RESEARCH: cap } as NodeJS.ProcessEnv) });
    let last = 0;
    const sw = new WantedSweeper(wcfg, { list, radarr, fetchImpl: w.fetchImpl, budget, now: () => t, sleep: async () => undefined, last: { get: () => last, set: (a) => void (last = a) } });
    const r1 = await sw.maybeRun();
    expect(r1?.incomplete).toBe('shared indexer budget refused');
    expect(searches(w.calls)).toHaveLength(0);
    cap = '50';
    t += 3_600_000 + 1; // budget is back; retried within the hour, not tomorrow
    const r2 = await sw.maybeRun();
    expect(r2?.searched).toEqual(['movie:1']);
    expect(last).toBe(t);
    expect(await sw.maybeRun()).toBeNull(); // done for today
    t += 24 * 3_600_000;
    expect(await sw.maybeRun()).not.toBeNull();
  });
  it('episodes: EpisodeSearch once aired; not while the pipeline is down; WANTED_SWEEP=off', async () => {
    const list = new WantedList(undefined, () => NOW);
    list.note({ key: 'ep:5', kind: 'episode', seriesId: 2, arrId: 5 });
    const calls: string[] = [];
    let aired = day(-1);
    const down: unknown[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}${init?.body ? ` ${init.body}` : ''}`);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/health') return j(down);
      if (u.pathname === '/api/v3/indexer') return j([{ protocol: 'usenet', enableAutomaticSearch: true }]);
      if (u.pathname === '/api/v3/episode') return j([{ id: 5, monitored: true, hasFile: false, airDateUtc: aired }]);
      return j({});
    }) as unknown as typeof fetch;
    const mk = () => new WantedSweeper(wcfg, { list, sonarr, fetchImpl, budget: new SharedIndexerBudget({ now: () => NOW }), now: () => NOW, sleep: async () => undefined });
    aired = day(2);
    expect((await mk().run()).waiting).toEqual(['ep:5']);
    expect(searches(calls)).toHaveLength(0);
    aired = day(-1);
    down.push({ source: 'IndexerStatusCheck', type: 'error', message: 'down' });
    expect((await mk().run()).incomplete).toMatch(/down/);
    expect(searches(calls)).toHaveLength(0);
    down.length = 0;
    expect((await mk().run()).searched).toEqual(['ep:5']);
    expect(searches(calls)).toEqual(['POST /api/v3/command {"name":"EpisodeSearch","episodeIds":[5]}']);
    expect(wantedConfigFromEnv({ WANTED_SWEEP: 'off' } as NodeJS.ProcessEnv).enabled).toBe(false);
    expect(await new WantedSweeper({ ...wcfg, enabled: false }, { list, sonarr, fetchImpl }).maybeRun()).toBeNull();
  });
  it('an episode is looked for as its day starts and every 3 hours until a day after its hour, then daily; nothing waits for the daily pass', async () => {
    let t = Date.parse('2026-12-24T20:00:00Z');
    let last = 0;
    const list = new WantedList(undefined, () => t);
    list.note({ key: 'ep:5', kind: 'episode', seriesId: 2, arrId: 5 });
    const at: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (init?.method === 'POST') at.push(new Date(t).toISOString().slice(0, 13));
      if (u.pathname === '/api/v3/health') return j([]);
      if (u.pathname === '/api/v3/indexer') return j([{ protocol: 'usenet', enableAutomaticSearch: true }]);
      if (u.pathname === '/api/v3/episode') return j([{ id: 5, monitored: true, hasFile: false, airDate: '2026-12-25', airDateUtc: '2026-12-26T01:00:00Z' }]);
      return j({});
    }) as unknown as typeof fetch;
    const sw = new WantedSweeper(wcfg, { list, sonarr, fetchImpl, budget: new SharedIndexerBudget({ now: () => t }), now: () => t, sleep: async () => undefined, last: { get: () => last, set: (a) => void (last = a) } });
    let passes = 0;
    for (; t < Date.parse('2027-01-05T00:00:00Z'); t += 3_600_000) if (await sw.maybeRun()) passes++;
    expect(at[0]).toBe('2026-12-25T00'); // the pass at 20:00 the day before would otherwise be the last for 24 hours
    const fresh = at.filter((x) => x < '2026-12-27T01');
    expect(fresh).toHaveLength(17); // 49 hours, one every 3
    expect(at.length - fresh.length).toBe(5); // then WANTED_MAX_SEARCHES daily looks, and it is let go
    expect(list.get('ep:5')).toBeUndefined();
    expect(passes).toBeLessThan(35); // never a pass every hour
  });
  it('a Get that already searched on the air day is looked at again three hours later, not at once', () => {
    const list = new WantedList(undefined, () => NOW);
    list.note({ key: 'ep:5', kind: 'episode', seriesId: 2, arrId: 5, searchedAt: NOW });
    expect(list.get('ep:5')).toMatchObject({ searchedAt: NOW, nextAt: NOW + 3 * 3_600_000 });
  });
  it('a title searched five times is dropped; the list survives a restart', async () => {
    const store = mem();
    const list = new WantedList(store, () => NOW);
    list.note({ key: 'movie:1', kind: 'movie', tmdbId: 1, arrId: 101 });
    list.put({ ...list.get('movie:1')!, n: 5 });
    const list2 = new WantedList(store, () => NOW);
    expect(list2.get('movie:1')?.n).toBe(5);
    const w = world({ 1: { id: 101, tmdbId: 1, monitored: true, hasFile: false, isAvailable: true } });
    const out = await new WantedSweeper(wcfg, { list: list2, radarr, fetchImpl: w.fetchImpl, budget: new SharedIndexerBudget({ now: () => NOW }), now: () => NOW, sleep: async () => undefined }).run();
    expect(out.dropped).toEqual(['movie:1']);
    expect(searches(w.calls)).toHaveLength(0);
  });
});

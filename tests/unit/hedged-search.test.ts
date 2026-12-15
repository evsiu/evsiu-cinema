// Hedged per-indexer search (server/src/pipeline/hedged-search.ts) with a fake Prowlarr and Sonarr.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv, looksLikePack, looksLikeTv, movieTitleMatches, queryOf, roughRank, seriesNameMatches, titleMatchesAbsolute, titleMatchesEpisode } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { PROWLARR, SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const cfg = (o = {}) => ({ ...hedgeConfigFromEnv({}), afterMs: 120, deadlineMs: 500, perIndexerMs: 3000, ...o });
const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Avatar S01E03', season: 1, episode: 3, ids: { tvdbId: 99, tmdbId: 5 } };
const budget = () => new SharedIndexerBudget({ config: () => ({ total: 100, consumers: { user: { priority: 0, reserve: 0, cap: 100 }, research: { priority: 1, reserve: 0, cap: 1 }, heal: { priority: 1, reserve: 0, cap: 1 }, prober: { priority: 2, reserve: 0, cap: 1 }, audit: { priority: 2, reserve: 0, cap: 1 }, keeper: { priority: 2, reserve: 0, cap: 1 }, findable: { priority: 3, reserve: 0, cap: 1 } } }) });

describe('title helpers', () => {
  it('matches the episode, multi-episode files and 1x03; a season pack is not an episode', () => {
    expect(titleMatchesEpisode('Avatar.S01E03.1080p.WEB-DL-NTb', 1, 3)).toBe(true);
    expect(titleMatchesEpisode('Avatar.S01E02E03.1080p', 1, 3)).toBe(true);
    expect(titleMatchesEpisode('Avatar 1x03 720p', 1, 3)).toBe(true);
    expect(titleMatchesEpisode('Avatar.S01E04.1080p', 1, 3)).toBe(false);
    expect(titleMatchesEpisode('Avatar.S02E03.1080p', 1, 3)).toBe(false);
    expect(looksLikePack('Avatar.S01.COMPLETE.1080p')).toBe(true);
    expect(looksLikePack('Avatar.S01E03.1080p')).toBe(false);
  });
  it('a TV release is never a movie answer (9 Dec: "Reactions.2022.S08E08" came back for Wicked\'s ID); movie titles pass', () => {
    for (const t of ['Reactions.2022.S08E08.1080p.PBS.WEB-DL.AAC2.0.H.264-FUZEER', 'Show.S03.COMPLETE.2160p', 'Show 1x03 720p', 'Show.Season.2.1080p']) expect(looksLikeTv(t)).toBe(true);
    for (const t of ['Wicked.2024.iTA-ENG.Bluray.2160p.HEVC.HDR.x265-CYBER', 'Dune.Part.Two.2024.2160p.UHD.BluRay.x265-STRiKES', 'Se7en.1995.2160p.UHD.BluRay', 'S1m0ne.2002.1080p.WEB-DL', '2001.A.Space.Odyssey.1968.2160p']) expect(looksLikeTv(t)).toBe(false);
  });
  it('anime absolute numbering: "Show - 01", E01, EP01v2 match episode 1; 1080p, 10, S01E01-tagged titles do not', () => {
    for (const t of ['Sousou no Frieren - 01 [1080p]', '[SubsPlease] Frieren - 01 (1080p) [ABCD].mkv', 'Frieren.E01.1080p.WEB', 'Frieren EP01v2 1080p']) expect(titleMatchesAbsolute(t, 1)).toBe(true);
    for (const t of ['Frieren - 10 [1080p]', 'Frieren - 1080p', 'Frieren.S01E01.1080p', 'Frieren - 11']) expect(titleMatchesAbsolute(t, 1)).toBe(false);
    expect(queryOf({ kind: 'sonarr', ids: { tvdbId: 9, anime: true, absolute: 1 }, season: 1, episode: 1 })).toMatchObject({ absolute: 1 });
    expect(queryOf({ kind: 'sonarr', ids: { tvdbId: 9, absolute: 1 }, season: 1, episode: 1 })).not.toHaveProperty('absolute');
  });
  it('an episode release must be of the show asked for (9 Dec: Severance S01E01 resolved to "Zapheap.S01E01")', () => {
    expect(seriesNameMatches('Zapheap.S01E01.1080p.WEB.H264-7VFr33104D', ['Severance'])).toBe(false);
    expect(seriesNameMatches('Severance.S01E01.Good.News.About.Hell.REPACK.2160p.ATVP.WEB-DL.DDP5.1.Atmos.HDR.HEVC-TEPES', ['Severance'])).toBe(true);
    expect(seriesNameMatches('Shogun.2024.S01E01.Anjin.REPACK.2160p.DSNP.WEB-DL', ['Shōgun'])).toBe(true);
    expect(seriesNameMatches('The.Office.US.S02E01.1080p', ['The Office'])).toBe(true);
    expect(seriesNameMatches('Office.S02E01.1080p', ['The Office'])).toBe(true);
    expect(seriesNameMatches('[Kitsune] DAN.DA.DAN.S01E01.REPACK2.1080p.CR.WEB-DL', ['DAN DA DAN'])).toBe(true);
    expect(seriesNameMatches("Marvels.Agents.of.S.H.I.E.L.D.S01E01.720p", ["Marvel's Agents of S.H.I.E.L.D."])).toBe(true);
    expect(seriesNameMatches('Law.and.Order.SVU.S25E01.1080p', ['Law & Order: Special Victims Unit', 'Law & Order: SVU'])).toBe(true);
    expect(seriesNameMatches('Shingeki.no.Kyojin.AKA.Attack.on.Titan.S01E01', ['Attack on Titan'])).toBe(true);
    expect(seriesNameMatches('Doctor.Who.2005.S01E01', ['Doctor Who (2005)'])).toBe(true);
    // not judged: no names, no episode tag (absolute-numbered anime), a bare tag
    expect(seriesNameMatches('Zapheap.S01E01', [])).toBe(true);
    expect(seriesNameMatches('[SubsPlease] Frieren - 01 (1080p)', ['Sousou no Frieren'])).toBe(true);
    expect(seriesNameMatches('S01E01.1080p.WEB', ['Severance'])).toBe(true);
    expect(queryOf({ kind: 'sonarr', ids: { tvdbId: 9, title: 'Severance', alt: ['Separación'] }, season: 1, episode: 1 })).toMatchObject({ names: ['Severance', 'Separación'] });
  });
  it('rough rank: preferred resolution first, cams last, brand-new posts a little lower', () => {
    expect(roughRank({ title: 'x 1080p WEB-DL' })).toBeGreaterThan(roughRank({ title: 'x 720p WEB-DL' }));
    expect(roughRank({ title: 'x 1080p HDCAM' })).toBeLessThan(0);
    expect(roughRank({ title: 'x 1080p WEB-DL', ageHours: 0.2 })).toBeLessThan(roughRank({ title: 'x 1080p WEB-DL', ageHours: 5 }));
  });
  it('queryOf builds ID queries only', () => {
    expect(queryOf(REQ)).toMatchObject({ kind: 'tv', tvdbId: 99, season: 1, episode: 3 });
    expect(queryOf({ kind: 'radarr', ids: { tmdbId: 5 } })).toMatchObject({ kind: 'movie', tmdbId: 5 });
    expect(queryOf({ kind: 'sonarr' })).toBeUndefined();
  });
});

describe('HedgedSearch', () => {
  it('queries every usenet indexer by ID in parallel and returns at the deadline with what arrived; the slow one is kept as late', async () => {
    w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Crawler', { delayMs: 1500 }); w.addIndexer(3, 'Torrenty', { protocol: 'torrent' });
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-A', indexerId: 1 });
    w.add(103, { title: 'Avatar.S01E03.720p-B', indexerId: 2 });
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const t0 = Date.now();
    const r = await h.search({ kind: 'tv', tvdbId: 99, season: 1, episode: 3 });
    expect(Date.now() - t0).toBeLessThan(900);
    expect(r.complete).toBe(false);
    expect(r.hits.map((x) => x.title)).toEqual(['Avatar.S01E03.1080p.WEB-DL-A']);
    expect(r.perIndexer.map((p) => p.status)).toEqual(['ok', 'pending']);
    // ID query, no name; torrent indexer never asked
    const q = w.prowlarrSearches[0]!.query;
    // Prowlarr reads IDs only as tokens inside `query` (plain tvdbId= / season= / ep= are ignored: an empty search, the recent feed)
    expect(new URLSearchParams(q).get('query')).toBe('{TvdbId:99}{Season:1}{Episode:3}'); expect(q).not.toContain('tvdbId=');
    expect(w.prowlarrSearches.map((s) => s.id).sort()).toEqual([1, 2]);
    const late = await r.late;
    expect(late.map((x) => x.title)).toEqual(['Avatar.S01E03.720p-B']);
    expect(h.lateFor({ kind: 'tv', tvdbId: 99, season: 1, episode: 3 })).toHaveLength(1);
  });

  it('a film is asked for by its IMDb id as a Prowlarr {ImdbId:} token (10 Dec 2026: the old imdbId= parameter was ignored and returned the feed)', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.2009.2160p.UHD.BluRay.x265-A', indexerId: 1 });
    const h = new HedgedSearch({ ...cfg(), movieText: false }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const r = await h.search({ kind: 'movie', tmdbId: 19995, imdbId: 'tt0499549', title: 'Avatar', year: 2009 });
    expect(new URLSearchParams(w.prowlarrSearches[0]!.query).get('query')).toBe('{ImdbId:tt0499549}');
    expect(r.hits.map((x) => x.title)).toEqual(['Avatar.2009.2160p.UHD.BluRay.x265-A']);
    // no IMDb id: the TMDB token
    w.prowlarrSearches.length = 0;
    await h.search({ kind: 'movie', tmdbId: 19995, title: 'Avatar', year: 2009 });
    expect(new URLSearchParams(w.prowlarrSearches[0]!.query).get('query')).toBe('{TmdbId:19995}');
  });

  it('an indexer that answers 429 is parked: the next search does not ask it again; each query is charged to the budget', async () => {
    w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Crawler', { status: 429 });
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    const b = budget();
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: b });
    const q = { kind: 'tv' as const, tvdbId: 99, season: 1, episode: 3 };
    const r1 = await h.search(q);
    expect(r1.perIndexer.find((p) => p.id === 2)!.status).toBe('rate-limited');
    expect(b.stats().used).toBe(2);
    const r2 = await h.search(q);
    expect(r2.perIndexer.find((p) => p.id === 2)!.status).toBe('parked');
    expect(w.prowlarrSearches.filter((s) => s.id === 2)).toHaveLength(1);
    expect(b.stats().used).toBe(3);
  });

  it('an indexer the budget refuses is not asked', async () => {
    w.addIndexer(1, 'NZBgeek');
    const b = new SharedIndexerBudget({ config: () => ({ total: 0, consumers: { user: { priority: 0, reserve: 0, cap: 0 }, research: { priority: 1, reserve: 0, cap: 0 }, heal: { priority: 1, reserve: 0, cap: 0 }, prober: { priority: 2, reserve: 0, cap: 0 }, audit: { priority: 2, reserve: 0, cap: 0 }, keeper: { priority: 2, reserve: 0, cap: 0 }, findable: { priority: 3, reserve: 0, cap: 0 } } }) });
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: b });
    const r = await h.search({ kind: 'tv', tvdbId: 99, season: 1, episode: 3 });
    expect(r.perIndexer[0]!.status).toBe('budget');
    expect(w.prowlarrSearches).toHaveLength(0);
  });
});

describe('the prefilter hook', () => {
  const mk = (hedge: HedgedSearch) => {
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const { triage } = w.triage();
    return new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, search: hedge.hook() });
  };

  it('arr search slow (5 s) + one slow indexer: the search phase ends near the deadline, the hedged hit is triaged and pushed', async () => {
    w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Crawler', { delayMs: 4000 });
    const hit = w.add(103, { title: 'Avatar.S01E03.2160p.WEB-DL-A', indexerId: 1 });
    w.searchDelayMs = 3000;
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const t0 = Date.now();
    const out = await mk(h).searchAndGrab(REQ);
    const total = Date.now() - t0;
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: hit.guid })]);
    expect(out.searchMs).toBeLessThan(1000); // vs 3000+ for the arr's own list
    expect(total).toBeLessThan(2000);
    expect(h.counters.usedHedge).toBe(1);
  });

  it('hedge hits without the top resolution wait for the arr\'s fuller list: its 2160p is grabbed, not the hedge\'s 1080p (Coco, 10 Dec 2026)', async () => {
    w.addIndexer(1, 'NZBgeek');
    // the arr's list is in its own (profile) order: 2160p first; the hedge's one indexer only has the 1080p
    const uhd = w.add(103, { title: 'Avatar.S01E03.2160p.WEB-DL-B', indexerId: 7 });
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-A', indexerId: 1 });
    w.searchDelayMs = 1500;
    const h = new HedgedSearch(cfg({ topWaitMs: 5000 }), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const out = await mk(h).searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: uhd.guid })]);
    expect(h.counters.usedHedge).toBe(0);
  });

  it('the wait is capped: an arr that never answers in time leaves the hedge\'s pick', async () => {
    w.addIndexer(1, 'NZBgeek');
    const hd = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-A', indexerId: 1 });
    w.searchDelayMs = 3000;
    const h = new HedgedSearch(cfg({ topWaitMs: 900 }), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const t0 = Date.now();
    await mk(h).searchAndGrab(REQ);
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: hd.guid })]);
  });

  it('arr search fast: no hedge query is made at all (no extra indexer cost)', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    await mk(h).searchAndGrab(REQ);
    expect(h.counters.hedged).toBe(0);
    expect(w.prowlarrSearches).toHaveLength(0);
  });

  it('hedge hits all dead: the arr\'s late list is the fallback and its release is grabbed', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p-DEAD', indexerId: 1, allDead: true });
    const good = w.add(103, { title: 'Avatar.S01E03.1080p-GOOD', indexerId: 9 });
    w.searchDelayMs = 700;
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const out = await mk(h).searchAndGrab(REQ);
    expect(out.action).toBe('grabbed');
    expect(w.grabbed.map((g) => g.guid)).toEqual([good.guid]);
  });

  it('no hedge hits at all: waits for the arr and uses its list', async () => {
    w.addIndexer(1, 'NZBgeek', { status: 503 });
    const good = w.add(103, { title: 'Avatar.S01E03.1080p-GOOD', indexerId: 9 });
    w.searchDelayMs = 600;
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const out = await mk(h).searchAndGrab(REQ);
    expect(out.action).toBe('grabbed');
    expect(w.grabbed[0]!.guid).toBe(good.guid);
  });

  it('nothing by the deadline and the arr too slow (an anime search): the late indexer\'s hits are used, not a timeout (9 Dec, Frieren)', async () => {
    w.addIndexer(1, 'NZBgeek', { delayMs: 900 });
    const hit = w.add(103, { title: 'Avatar.S01E03.1080p-LATE', indexerId: 1 });
    w.searchDelayMs = 6000;
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const t0 = Date.now();
    const out = await mk(h).searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([hit.guid]);
    expect(Date.now() - t0).toBeLessThan(4000);
  });

  it('kill switch: HEDGED_SEARCH=off never queries Prowlarr', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p-A', indexerId: 1 });
    w.searchDelayMs = 400;
    const h = new HedgedSearch(cfg({ mode: 'off' }), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    await mk(h).searchAndGrab(REQ);
    expect(w.prowlarrSearches).toHaveLength(0);
  });
});

describe('indexersDown (9 Dec, Wildwood: NZBgeek unreachable + Usenet-Crawler over its limit read as "not found")', () => {
  const fake = (status: { indexerId: number; disabledTill?: string }[] | 'fail') => (async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith('/api/v1/indexer')) return new Response(JSON.stringify([{ id: 24, name: 'NZBgeek', enable: true, protocol: 'usenet' }, { id: 25, name: 'Usenet-Crawler', enable: true, protocol: 'usenet' }, { id: 3, name: '1337x', enable: true, protocol: 'torrent' }]), { status: 200 });
    if (u.endsWith('/api/v1/indexerstatus')) return status === 'fail' ? new Response('x', { status: 500 }) : new Response(JSON.stringify(status), { status: 200 });
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  const soon = new Date(Date.now() + 600_000).toISOString();
  const past = new Date(Date.now() - 600_000).toISOString();

  it('every usenet indexer disabled by Prowlarr: their names', async () => {
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 24, disabledTill: soon }, { indexerId: 25, disabledTill: soon }]) });
    expect(await h.indexersDown()).toEqual(['NZBgeek', 'Usenet-Crawler']);
  });
  it('one still answering, an expired disable, or an unreadable status: null (an honest not-found)', async () => {
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 24, disabledTill: soon }]) }).indexersDown()).toBeNull();
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 24, disabledTill: soon }, { indexerId: 25, disabledTill: past }]) }).indexersDown()).toBeNull();
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake('fail') }).indexersDown()).toBeNull();
  });
  it('indexersPaused: some out while another answers (14 Dec 2026, Clayface: Usenet-Crawler at its daily limit), else null', async () => {
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 25, disabledTill: soon }]) }).indexersPaused()).toEqual(['Usenet-Crawler']);
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 24, disabledTill: soon }, { indexerId: 25, disabledTill: soon }]) }).indexersPaused()).toBeNull();
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 25, disabledTill: past }]) }).indexersPaused()).toBeNull();
    expect(await new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake('fail') }).indexersPaused()).toBeNull();
  });
  it('an indexer parked here after an error counts as down too', async () => {
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: fake([{ indexerId: 24, disabledTill: soon }]) });
    h.park(25);
    expect(await h.indexersDown()).toEqual(['NZBgeek', 'Usenet-Crawler']);
  });
});

describe('a film is found by name too, and only its own releases count (10 Dec 2026)', () => {
  it('movieTitleMatches: the words before the year are one of the film\'s names, the year within one', () => {
    const dp = ['Deadpool & Wolverine'];
    expect(movieTitleMatches('Deadpool.and.Wolverine.2024.2160p.UHD.BluRay.TrueHD.7.1.DoVi.HDR10.x265-W4NK3R', dp, 2024)).toBe(true);
    expect(movieTitleMatches('Deadpool &amp; Wolverine.2024.2160p.UHD.BluRay.HDR.DoVi', dp, 2024)).toBe(true);
    expect(movieTitleMatches('Deadpool.&.Wolverine.2024.iTA-ENG.WEB-DL.2160p', dp, 2024)).toBe(true);
    expect(movieTitleMatches('Deadpool.2016.2160p.UHD.BluRay', dp, 2024)).toBe(false);
    expect(movieTitleMatches('Ant-Man.and.the.Wasp.Quantumania.2023.IMAX.2160p.DSNP.WEB-DL', dp, 2024)).toBe(false);
    expect(movieTitleMatches('Furiosa.A.Mad.Max.Saga.2024.REPACK2.2160p.WEB-DL', ['Furiosa: A Mad Max Saga'], 2024)).toBe(true);
    expect(movieTitleMatches('2001.A.Space.Odyssey.1968.2160p.UHD', ['2001: A Space Odyssey'], 1968)).toBe(true);
    expect(movieTitleMatches('Blade.Runner.2049.2017.2160p.BluRay', ['Blade Runner 2049'], 2017)).toBe(true);
    expect(movieTitleMatches('The.Fall.Guy.2024.UHD.BluRay.2160p', ['The Fall Guy'], 2024)).toBe(true);
    expect(movieTitleMatches('Amelie.2001.1080p.BluRay', ['Amélie', 'Le Fabuleux Destin d\'Amélie Poulain'], 2001)).toBe(true);
    expect(movieTitleMatches('Le.Fabuleux.Destin.d.Amelie.Poulain.2001.2160p', ['Amélie', 'Le Fabuleux Destin d\'Amélie Poulain'], 2001)).toBe(false); // "d amelie" vs "damelie": strict, falls to the arr's list
    expect(movieTitleMatches('Civil.War.2024.PROPER.UHD.BluRay.2160p', ['Civil War'], 2025)).toBe(true);
    expect(movieTitleMatches('Civil.War.2024.PROPER.UHD.BluRay.2160p', ['Civil War'], 2019)).toBe(false);
  });

  it('a film is asked for by ID and by name; junk in any answer is dropped', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(500, { title: 'Ant-Man.and.the.Wasp.Quantumania.2023.IMAX.2160p.DSNP.WEB-DL', indexerId: 1 });
    w.add(500, { title: 'A.Lenda.das.Nuvens.Rosadas.S01E03.2160p.IQ.WEB-DL', indexerId: 1 });
    w.add(500, { title: 'Deadpool.and.Wolverine.2024.2160p.UHD.BluRay.TrueHD.7.1.DoVi.HDR10.x265-W4NK3R', indexerId: 1, nameOnly: 'Deadpool' });
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const q = queryOf({ kind: 'radarr', ids: { tmdbId: 533535, title: 'Deadpool & Wolverine', year: 2024 } })!;
    expect(q).toMatchObject({ title: 'Deadpool & Wolverine', year: 2024 });
    const r = await h.search(q);
    expect(r.hits.map((x) => x.title)).toEqual(['Deadpool.and.Wolverine.2024.2160p.UHD.BluRay.TrueHD.7.1.DoVi.HDR10.x265-W4NK3R']);
    expect(w.prowlarrSearches).toHaveLength(2);
    expect(r.perIndexer.map((p) => p.name).sort()).toEqual(['NZBgeek', 'NZBgeek (name)']);
    // HEDGE_MOVIE_TEXT=off: the ID query only (still filtered to the film's names)
    const off = new HedgedSearch(cfg({ movieText: false }), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    expect((await off.search(q)).hits).toHaveLength(0);
    // with an IMDb id: the {ImdbId:} token AND the name, side by side
    w.prowlarrSearches.length = 0;
    await h.search(queryOf({ kind: 'radarr', ids: { tmdbId: 533535, imdbId: 'tt6263850', title: 'Deadpool & Wolverine', year: 2024 } })!);
    expect(w.prowlarrSearches.map((x) => new URLSearchParams(x.query).get('query')).sort()).toEqual(['Deadpool & Wolverine 2024', '{ImdbId:tt6263850}']);
  });

  it('a brand-new film the indexer has not tagged with its IMDb id yet is still found by name (Clayface, 11 Dec 2026)', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(500, { title: 'Clayface.2026.2160p.AMZN.WEB-DL.DDP5.1.H.265-BiOMA', indexerId: 1, nameOnly: 'Clayface' });
    const h = new HedgedSearch(cfg(), { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const r = await h.search(queryOf({ kind: 'radarr', ids: { tmdbId: 1400940, imdbId: 'tt34890576', title: 'Clayface', year: 2026 } })!);
    expect(r.hits.map((x) => x.title)).toEqual(['Clayface.2026.2160p.AMZN.WEB-DL.DDP5.1.H.265-BiOMA']);
  });
});

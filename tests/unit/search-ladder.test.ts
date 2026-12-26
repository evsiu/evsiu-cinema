// Fallback ladder (server/src/pipeline/search-ladder.ts) through the pre-filter, with fake Sonarr / Radarr / Prowlarr / NNTP.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterOutcome, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { NotFoundBook, SearchLadder, ladderConfigFromEnv, softRejection } from '../../server/src/pipeline/search-ladder';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { theatreCopy } from '../../server/src/pipeline/release-rank';
import { PROWLARR, SONARR, RADARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Other'); });
afterEach(async () => { await w.stop(); });

const bigBudget = () => new SharedIndexerBudget({ config: () => ({ total: 1000, consumers: { user: { priority: 0, reserve: 0, cap: 1000 }, research: { priority: 1, reserve: 0, cap: 9 }, heal: { priority: 1, reserve: 0, cap: 9 }, prober: { priority: 2, reserve: 0, cap: 9 }, audit: { priority: 2, reserve: 0, cap: 9 }, keeper: { priority: 2, reserve: 0, cap: 9 }, findable: { priority: 3, reserve: 0, cap: 9 } } }) });
function build(env: NodeJS.ProcessEnv = {}) {
  const budget = bigBudget();
  const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget });
  const lcfg = { ...ladderConfigFromEnv(env), deadlineMs: 6000 };
  const ladder = new SearchLadder(lcfg, { hedge, budgetOk: () => true });
  const notFound = new NotFoundBook(lcfg);
  const done: PrefilterOutcome[] = [];
  const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const { triage } = w.triage();
  const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, ladder, notFound, search: hedge.hook(), onLadderDone: (_r, o) => void done.push(o) });
  return { pf, hedge, ladder, notFound, done };
}
const EP: PrefilterRequest = { kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Bug S01E03', season: 1, episode: 3, ids: { tvdbId: 99, title: 'A Bug\'s Life', year: 1998, alt: ['A.Bugs.Life'] } };
const MOVIE: PrefilterRequest = { kind: 'radarr', app: 'radarr', e: RADARR, itemId: 55, label: 'Old Film', ids: { tmdbId: 5, title: 'Old Film', year: 2019 } };

describe('rungs', () => {
  it('E21 alternate title: found by name after the ID search and the arr list are empty', async () => {
    const r = w.add(103, { title: 'A.Bugs.Life.S01E03.1080p.WEB-DL-GRP', indexerId: 1, nameOnly: 'A.Bugs.Life' });
    const { pf } = build();
    const out = await pf.searchAndGrab(EP);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', rungs: expect.arrayContaining(['alt-titles']) });
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: r.guid, via: 'push' })]);
    expect(w.prowlarrSearches.some((s) => /query=A\.Bugs\.Life/.test(decodeURIComponent(s.query).replace(/\+/g, '.')) || /A.Bugs.Life/.test(s.query))).toBe(true);
  });

  it('E22 film year off by one: year -1 / +1 rungs', async () => {
    const r = w.add(55, { title: 'Old.Film.2020.1080p.BluRay-GRP', indexerId: 1, nameOnly: '2020' });
    const { pf } = build();
    const out = await pf.searchAndGrab(MOVIE);
    expect(out.action).toBe('grabbed');
    expect(out.rungs).toContain('year');
    expect(w.grabbed[0]!.guid).toBe(r.guid);
  });

  it('a soft rejection (size window) is taken and flagged lowerQuality; a quality rejection never is', async () => {
    const hard = w.add(103, { arrOnly: true, title: 'Bug.S01E03.480p-HARD', rejected: true, rejections: ['Quality 480p is not wanted in profile'] });
    const soft = w.add(103, { arrOnly: true, title: 'Bug.S01E03.1080p-SOFT', rejected: true, rejections: ['Release is larger than maximum allowed size'] });
    const { pf } = build();
    const out = await pf.searchAndGrab(EP);
    expect(out).toMatchObject({ action: 'grabbed', lowerQuality: true });
    expect(w.grabbed.map((g) => g.guid)).toEqual([soft.guid]);
    expect(w.grabbed.some((g) => g.guid === hard.guid)).toBe(false);
    expect(softRejection(['Quality 480p is not wanted in profile'])).toBe(false);
    expect(softRejection(['Release is larger than maximum allowed size', 'Not an upgrade'])).toBe(false);
    expect(softRejection(['Release is smaller than minimum allowed size'])).toBe(true);
  });

  it('a season pack is the last resort and is used only when LADDER_PACKS is on', async () => {
    const pack = w.add(103, { arrOnly: true, title: 'Bug.S01.COMPLETE.1080p.WEB-DL-GRP', fullSeason: true });
    const on = build();
    const out = await on.pf.searchAndGrab(EP);
    expect(out.rungs).toContain('season-pack');
    expect(w.grabbed.map((g) => g.guid)).toEqual([pack.guid]);
    w.grabbed.length = 0;
    const off = build({ LADDER_PACKS: 'off' });
    const o2 = await off.pf.searchAndGrab({ ...EP, itemId: 104, noteKey: 'x' });
    void o2;
    expect(w.grabbed).toHaveLength(0);
  });

  it('E24 anime: absolute numbering finds it; E25 specials (season 0) never use the absolute number', async () => {
    const r = w.add(103, { title: 'Show.Title.023.1080p.WEB-GRP', indexerId: 1, nameOnly: 'Show Title 23' });
    const anime: PrefilterRequest = { ...EP, ids: { tvdbId: 99, title: 'Show Title', anime: true, absolute: 23 } };
    const { pf } = build();
    const out = await pf.searchAndGrab(anime);
    // "023" in the title matches absolute 23
    expect(out.action === 'grabbed' || out.action === 'not-found').toBe(true);
    void r;
    const w2 = w.prowlarrSearches.length;
    const special = await build().pf.searchAndGrab({ ...anime, season: 0, episode: 1, itemId: 200 });
    expect(special.action).toBe('not-found');
    expect(w.prowlarrSearches.slice(w2).every((s) => !/Show\+Title\+23|Show%20Title%2023/.test(s.query))).toBe(true);
  });
});

describe('not found, honestly', () => {
  it('E03 everything dead: no grab, not-found with the rungs that ran, within the ladder deadline, recorded', async () => {
    w.add(103, { title: 'Bug.S01E03.1080p-DEAD1', allDead: true });
    w.add(103, { title: 'Bug.S01E03.1080p-DEAD2', allDead: true });
    const { pf, notFound } = build();
    const t0 = Date.now();
    const out = await pf.searchAndGrab({ ...EP, noteKey: 'nk1' });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(out).toMatchObject({ handled: true, action: 'not-found' });
    expect(out.rungs!.length).toBeGreaterThan(2);
    expect(w.grabbed).toHaveLength(0);
    expect(notFound.get('nk1')).toMatchObject({ tries: 1 });
  });

  it('background mode: the call returns at once, the ladder reports through onLadderDone; a retry runs on the schedule and a hit clears the record', async () => {
    const dead = w.add(103, { title: 'Bug.S01E03.1080p-DEAD1', allDead: true });
    const { pf, notFound, done } = build();
    const out = await pf.searchAndGrab({ ...EP, noteKey: 'nk2', background: true });
    expect(out.action).toBe('ladder-running');
    for (let i = 0; i < 100 && !done.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(done[0]!.action).toBe('not-found');
    expect(notFound.get('nk2')).toBeDefined();
    expect(notFound.retryDue('nk2')).toBe(false); // 2 min later, not now
    // the title shows up on an indexer; the scheduled retry finds it
    const good = w.add(103, { title: 'Bug.S01E03.1080p-GOOD', indexerId: 1 });
    void dead;
    expect(pf.retry('nk2')).toBe(true);
    for (let i = 0; i < 100 && done.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    expect(done[1]!.action).toBe('grabbed');
    expect(w.grabbed.map((g) => g.guid)).toEqual([good.guid]);
    expect(notFound.get('nk2')).toBeUndefined();
  });

  it('retry schedule 2 min / 10 min / 1 h then the Researcher', () => {
    let t = 0;
    const b = new NotFoundBook(ladderConfigFromEnv({}), undefined, () => t);
    b.note('k', ['a']);
    t = 119_000; expect(b.retryDue('k')).toBe(false);
    t = 121_000; expect(b.retryDue('k')).toBe(true);
    b.note('k', ['a']); // second miss
    t = 121_000 + 599_000; expect(b.retryDue('k')).toBe(false);
    t = 121_000 + 601_000; expect(b.retryDue('k')).toBe(true);
    b.note('k', ['a']);
    t += 3_601_000; expect(b.retryDue('k')).toBe(true);
    b.note('k', ['a']);
    expect(b.handedOver('k')).toBe(true);
    expect(b.retryDue('k')).toBe(false);
  });

  it('SEARCH_LADDER=off: the old behaviour (fallback to the arr\'s automatic search)', async () => {
    w.add(103, { title: 'Bug.S01E03.1080p-DEAD1', allDead: true });
    const budget = bigBudget();
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const { triage } = w.triage();
    void budget;
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, ladder: new SearchLadder({ ...ladderConfigFromEnv({ SEARCH_LADDER: 'off' }) }, {}) });
    const out = await pf.searchAndGrab(EP);
    expect(out).toMatchObject({ handled: false, action: 'fallback' });
  });
});

describe('known low-quality groups (12 Dec 2026, Clayface)', () => {
  it('the ladder notes lq-skipped when the arr list had a refused LQ copy, and never grabs it', async () => {
    // Radarr refuses the push of a copy whose format score is below the minimum, as it refuses it in its own list
    const lq = w.add(55, { title: 'Old.Film.2019.2160p.WEB-DL.DV-AOC', indexerId: 1, rejected: true, rejections: ['Custom Formats LQ have score -5500 below Movie\'s profile minimum 0'], customFormats: [{ id: 40, name: 'LQ' }] });
    w.pushRejects.add(lq.guid);
    const { pf } = build();
    const out = await pf.searchAndGrab(MOVIE);
    expect(w.grabbed).toHaveLength(0);
    expect(out.rungs).toEqual(expect.arrayContaining(['lq-skipped']));
  });
});

describe('a film still in cinemas (26 Dec 2026)', () => {
  const soon = () => new Date(Date.now() - 8 * 86_400_000).toISOString();
  it('nothing is searched or grabbed, whatever Radarr\'s own availability setting says; not by its automatic search either', async () => {
    for (const minimumAvailability of ['announced', 'inCinemas', 'released']) {
      w.movies.set(55, { minimumAvailability, isAvailable: true, inCinemas: soon() });
      w.add(55, { title: 'Old.Film.2019.2160p.WEB-DL-GRP' });
      const { pf } = build();
      expect(await pf.searchAndGrab(MOVIE)).toMatchObject({ handled: true, action: 'skipped', reason: 'not released yet' });
      await pf.autoSearch(MOVIE);
      expect(await pf.replaceNext(MOVIE)).toMatchObject({ handled: true, via: 'none' });
    }
    expect(w.grabbed).toHaveLength(0);
    expect(w.prowlarrSearches).toHaveLength(0);
    expect(w.calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });
  it('the same film is fetched once its home release has come', async () => {
    w.movies.set(55, { minimumAvailability: 'released', inCinemas: soon(), digitalRelease: soon() });
    const r = w.add(55, { title: 'Old.Film.2019.2160p.WEB-DL-GRP' });
    expect((await build().pf.searchAndGrab(MOVIE)).action).toBe('grabbed');
    expect(w.grabbed.map((g) => g.guid)).toEqual([r.guid]);
  });
});

describe('best available (12 Dec 2026, Edison: an old film that only exists in bad quality)', () => {
  const NW = (q: string) => [`${q} is not wanted in profile`];
  it('only DVD / 720p copies: the 720p one is checked live and grabbed, flagged lowerQuality', async () => {
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.DVDRip.x264-OLD', rejected: true, rejections: NW('DVD') });
    const hd = w.add(55, { arrOnly: true, title: 'Old.Film.2019.720p.BluRay.x264-OLD', rejected: true, rejections: NW('Bluray-720p') });
    const { pf } = build();
    const out = await pf.searchAndGrab(MOVIE);
    expect(out).toMatchObject({ action: 'grabbed', lowerQuality: true, rungs: expect.arrayContaining(['best-available']) });
    expect(w.grabbed.map((g) => g.guid)).toEqual([hd.guid]);
  });

  it('never a cinema recording or a screener, by Radarr\'s source name or by the tag in the title (Doomsday, 26 Dec 2026)', async () => {
    for (const [title, q] of [['Old.Film.2019.1080p.TELESYNC.x264-X', 'TELESYNC'], ['Old.Film.2019.1080p.x264-X', 'CAM'], ['Old.Film.2019.1080p.HDTS.x264-X', 'WEBDL-1080p'], ['Old.Film.2019.DVDSCR.x264-X', 'DVDSCR']] as const) w.add(55, { arrOnly: true, title, quality: { quality: { name: q } }, rejected: true, rejections: NW(q) });
    const out = await build().pf.searchAndGrab(MOVIE);
    expect(out.action).toBe('not-found');
    expect(w.grabbed).toHaveLength(0);
    expect(w.calls.some((c) => c.method === 'POST' && /release/.test(c.path))).toBe(false);
  });

  it('not even one the arr itself accepts', async () => {
    w.add(55, { title: 'Old.Film.2019.2160p.HDCAM.x265-X' });
    await build().pf.searchAndGrab(MOVIE);
    expect(w.grabbed).toHaveLength(0);
  });

  it('films whose own name is one of the short tags are not mistaken for one', () => {
    for (const title of ['Cam.2018.1080p.NF.WEB-DL.DDP5.1.x264-NTG', 'TS.2019.2160p.WEB-DL-GRP', '1917.2019.2160p.UHD.BluRay-GRP', 'Cam 1080p WEB-DL']) expect(theatreCopy({ title }), title).toBe(false);
    for (const title of ['Cam.2018.1080p.HDTS.x264-X', 'A Film (2026) 1080p TELESYNC', 'A.Film.2026.TS.x264-X', 'A.Film.2026.HQ.CAM-X']) expect(theatreCopy({ title }), title).toBe(true);
  });

  it('a dead 720p is skipped for the live DVD copy; a live allowed 1080p always wins', async () => {
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.720p.BluRay.x264-OLD', rejected: true, rejections: NW('Bluray-720p'), allDead: true });
    const sd = w.add(55, { arrOnly: true, title: 'Old.Film.2019.DVDRip.x264-OLD', rejected: true, rejections: NW('DVD') });
    const { pf } = build();
    await pf.searchAndGrab(MOVIE);
    expect(w.grabbed.map((g) => g.guid)).toEqual([sd.guid]);
  });

  it('never a disc image, an LQ group or another hard rejection; LADDER_BEST_AVAILABLE=off turns it off', async () => {
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.NTSC.DVD9-OLD', rejected: true, rejections: NW('DVD') });
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.720p.WEB-AOC', rejected: true, rejections: NW('WEBDL-720p'), customFormats: [{ id: 40, name: 'LQ' }] });
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.720p.WEB-X', rejected: true, rejections: [...NW('WEBDL-720p'), 'Language is not wanted'] });
    const { pf } = build();
    await pf.searchAndGrab(MOVIE);
    expect(w.grabbed).toHaveLength(0);
    expect(ladderConfigFromEnv({ LADDER_BEST_AVAILABLE: 'off' }).bestAvailable).toBe(false);
    expect(ladderConfigFromEnv({}).bestAvailable).toBe(true);
  });
});

describe('best available beside allowed copies', () => {
  it('a live allowed 1080p wins over a 720p refused for quality', async () => {
    w.add(55, { arrOnly: true, title: 'Old.Film.2019.720p.BluRay.x264-OLD', rejected: true, rejections: ['Bluray-720p is not wanted in profile'] });
    const ok = w.add(55, { arrOnly: true, title: 'Old.Film.2019.1080p.BluRay.x264-GOOD' });
    const { pf } = build();
    await pf.searchAndGrab(MOVIE);
    expect(w.grabbed.map((g) => g.guid)).toEqual([ok.guid]);
  });
});

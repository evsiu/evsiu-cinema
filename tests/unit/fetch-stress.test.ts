// Stress matrix of the search and download rules (12 Dec 2026, Edison: "it needs to work 100% of the time"). Every row is one title shape
// seen live or likely: what must be grabbed (exactly one copy, never two), or the honest answer when nothing can be. Runs the real pre-filter,
// triage (NNTP STAT against a fake provider) and the fallback ladder against a fake Radarr / Sonarr / Prowlarr.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { COPIES_BROKEN_RUNG, DeadReleaseMemory, LQ_SKIPPED_RUNG, ReleasePrefilter, TAKEN_DOWN_RUNG, prefilterConfigFromEnv, type PrefilterOutcome, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { NotFoundBook, SearchLadder, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { PROWLARR, RADARR, SONARR, World, type ReleaseSpec } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); w.addIndexer(2, 'Usenet-Crawler'); });
afterEach(async () => { await w.stop(); });

const budget = () => new SharedIndexerBudget({ config: () => ({ total: 1000, consumers: { user: { priority: 0, reserve: 0, cap: 1000 }, research: { priority: 1, reserve: 0, cap: 9 }, heal: { priority: 1, reserve: 0, cap: 9 }, prober: { priority: 2, reserve: 0, cap: 9 }, audit: { priority: 2, reserve: 0, cap: 9 }, keeper: { priority: 2, reserve: 0, cap: 9 }, findable: { priority: 3, reserve: 0, cap: 9 } } }) });
function make() {
  const b = budget();
  const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: b });
  const lcfg = { ...ladderConfigFromEnv({}), deadlineMs: 6000 };
  const notes: string[][] = [];
  const notFound = new NotFoundBook(lcfg);
  const note = notFound.note.bind(notFound);
  notFound.note = (k, r) => { notes.push(r); return note(k, r); };
  const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const { triage } = w.triage();
  const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, ladder: new SearchLadder(lcfg, { hedge, budgetOk: () => true }), notFound, search: hedge.hook() });
  return { pf, notes };
}
async function run(req: PrefilterRequest): Promise<{ out: PrefilterOutcome; notes: string[][] }> {
  const { pf, notes } = make();
  const out = await pf.searchAndGrab(req);
  return { out, notes };
}
const FILM: PrefilterRequest = { kind: 'radarr', app: 'radarr', e: RADARR, itemId: 55, label: 'Film', ids: { tmdbId: 5, title: 'Old Film', year: 1952 } };
const EP: PrefilterRequest = { kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Show S01E03', season: 1, episode: 3, ids: { tvdbId: 99, title: 'Old Show', year: 1965 } };
const NW = (q: string) => ({ rejected: true, rejections: [`${q} is not wanted in profile`] });
const LQ = { customFormats: [{ id: 40, name: 'LQ' }] };
const rarSet = (base: string, mixed: boolean) => [
  ...Array.from({ length: 9 }, (_, i) => ({ name: `${base}.part${String(i + 1).padStart(2, '0')}.rar`, segments: 3 })),
  ...Array.from({ length: 6 }, (_, i) => ({ name: `${base}.part${mixed ? String(i + 10).padStart(3, '0') : String(i + 10)}.rar`, segments: 3 })),
];

interface Row { name: string; req: PrefilterRequest; item: number; rels: (ReleaseSpec & { want?: true })[]; expect: 'grab' | 'none'; takenDown?: boolean; lqSkipped?: boolean; broken?: boolean }
const F = (name: string, rels: Row['rels'], expectGrab: 'grab' | 'none', extra: Partial<Row> = {}): Row => ({ name, req: FILM, item: 55, rels, expect: expectGrab, ...extra });
const E = (name: string, rels: Row['rels'], expectGrab: 'grab' | 'none', extra: Partial<Row> = {}): Row => ({ name, req: EP, item: 103, rels, expect: expectGrab, ...extra });

const ROWS: Row[] = [
  F('new 4K film: live 2160p wins over live 1080p', [{ title: 'Old.Film.1952.1080p.BluRay.x264-A' }, { title: 'Old.Film.1952.2160p.WEB-DL.HDR-B', want: true as const }].reverse(), 'grab'),
  F('every 4K copy taken down: the live 1080p', [{ title: 'Old.Film.1952.2160p.WEB-DL-A', allDead: true }, { title: 'Old.Film.1952.2160p.WEB-DL-B', allDead: true }, { title: 'Old.Film.1952.1080p.WEB-DL-C', want: true }], 'grab'),
  F('old film, only DVD and 720p: the 720p', [{ title: 'Old.Film.1952.DVDRip.x264-OLD', arrOnly: true, ...NW('DVD') }, { title: 'Old.Film.1952.720p.BluRay.x264-OLD', arrOnly: true, ...NW('Bluray-720p'), want: true }], 'grab'),
  F('old film, only a DVDRip: the DVDRip', [{ title: 'Old.Film.1952.DVDRip.XviD-OLD', arrOnly: true, ...NW('DVD'), want: true }], 'grab'),
  F('old film, only a 480p WEB: taken', [{ title: 'Old.Film.1952.480p.WEB-DL.x264-OLD', arrOnly: true, ...NW('WEBDL-480p'), want: true }], 'grab'),
  F('old film, 1080p copies gone, 720p live: the 720p, never "taken down"', [{ title: 'Old.Film.1952.1080p.BluRay-A', allDead: true }, { title: 'Old.Film.1952.720p.BluRay-OLD', arrOnly: true, ...NW('Bluray-720p'), want: true }], 'grab'),
  F('old film, only a DVD9 disc image: nothing, plain not-found', [{ title: 'Old.Film.1952.NTSC.DVD9-OLD', arrOnly: true, ...NW('DVD') }], 'none', { takenDown: false }),
  F('old film, only an LQ 720p: nothing', [{ title: 'Old.Film.1952.720p.WEB-AOC', arrOnly: true, ...NW('WEBDL-720p'), ...LQ }], 'none'),
  F('takedown with an LQ copy left: nothing, says LQ skipped', [{ title: 'Old.Film.1952.2160p.WEB-DL-A', allDead: true }, { title: 'Old.Film.1952.2160p.WEB-DL-AOC', arrOnly: true, rejected: true, rejections: ['Custom Formats LQ have score -5500 below Movie\'s profile minimum 0'], ...LQ }], 'none', { takenDown: true, lqSkipped: true }),
  F('every copy taken down: "taken down"', [{ title: 'Old.Film.1952.2160p.WEB-DL-A', allDead: true }, { title: 'Old.Film.1952.1080p.WEB-DL-B', allDead: true }], 'none', { takenDown: true }),
  F('nothing on the indexers: plain not-found', [], 'none', { takenDown: false }),
  F('only a mixed-width RAR set (complete): grabbed as last resort', [{ title: 'Old.Film.1952.1080p.BluRay-OBF', files: rarSet('obf', true), want: true }], 'grab'),
  F('mixed-width RAR set beside a clean copy: the clean one', [{ title: 'Old.Film.1952.1080p.BluRay-OBF', files: rarSet('obf', true) }, { title: 'Old.Film.1952.1080p.BluRay-CLEAN', files: rarSet('cln', false), want: true }], 'grab'),
  F('only a split RAR set whose first volume is misnamed (KaKa shape): grabbed', [{ title: 'Old.Film.1952.1080p.BluRay-KaKa', files: [{ name: 'Old.Film.1952.1080p.BluRay-KaKa.part01.rar', segments: 3 }, ...Array.from({ length: 5 }, (_, i) => ({ name: `kaka-oldfilm.r0${i}`, segments: 3 }))], want: true }], 'grab'),
  F('a RAR set whose first volume is junk is skipped; the next copy is', [{ title: 'Old.Film.1952.2160p.BluRay-JUNK', files: rarSet('junk', false), junkVolumes: (n) => /part01\./.test(n) }, { title: 'Old.Film.1952.1080p.BluRay-OK', want: true }], 'grab'),
  F('the only copy has a junk first volume: nothing grabbed', [{ title: 'Old.Film.1952.1080p.BluRay-JUNK', files: rarSet('junk', false), junkVolumes: (n) => /part01\./.test(n) }], 'none', { takenDown: false, broken: true }),
  F('an executable payload is never grabbed; the next copy is', [{ title: 'Old.Film.1952.2160p.WEB-DL-EXE', files: [{ name: 'Old.Film.exe', segments: 3 }] }, { title: 'Old.Film.1952.1080p.WEB-DL-OK', want: true }], 'grab'),
  F('a copy with articles missing mid-file is skipped', [{ title: 'Old.Film.1952.2160p.WEB-DL-HOLE', killed: (_n, i) => i === 4 }, { title: 'Old.Film.1952.2160p.WEB-DL-OK', want: true }], 'grab'),
  F('an indexer that refuses the NZB (429): the next copy', [{ title: 'Old.Film.1952.2160p.WEB-DL-429', nzbStatus: 429, indexerId: 2, indexer: 'Usenet-Crawler' }, { title: 'Old.Film.1952.1080p.WEB-DL-OK', want: true }], 'grab'),
  F('foreign title found only by its other name', [{ title: 'Vieux.Film.1952.1080p.BluRay-FR', nameOnly: 'Vieux', want: true }], 'grab', { req: { ...FILM, ids: { ...FILM.ids!, alt: ['Vieux Film'] } } }),
  F('old film, only an upscaled 720p: nothing', [{ title: 'Old.Film.1952.720p.AI.Upscale.x264-UP', arrOnly: true, ...NW('Bluray-720p') }], 'none'),
  F('old film, 720p with hardcoded subs beside a clean DVDRip: the DVDRip', [{ title: 'Old.Film.1952.720p.HC.WEBRip-X', arrOnly: true, ...NW('WEBRip-720p') }, { title: 'Old.Film.1952.DVDRip.x264-OLD', arrOnly: true, ...NW('DVD'), want: true }], 'grab'),
  F('old film: the 720p is dead and the 576p is live', [{ title: 'Old.Film.1952.720p.BluRay-OLD', arrOnly: true, ...NW('Bluray-720p'), allDead: true }, { title: 'Old.Film.1952.576p.BluRay-PAL', arrOnly: true, ...NW('Bluray-576p'), want: true }], 'grab'),
  E('old show, single episode only in 720p: the 720p', [{ title: 'Old.Show.S01E03.720p.HDTV.x264-OLD', arrOnly: true, ...NW('HDTV-720p'), want: true }], 'grab'),
  E('old show, only a DVD season pack: the pack', [{ title: 'Old.Show.S01.DVDRip.x264-OLD', arrOnly: true, fullSeason: true, ...NW('DVD'), want: true }], 'grab'),
  E('show, allowed season pack only: the pack', [{ title: 'Old.Show.S01.1080p.WEB-DL-PACK', arrOnly: true, fullSeason: true, want: true }], 'grab'),
  E('new episode, 2160p live', [{ title: 'Old.Show.S01E03.2160p.WEB-DL-A', want: true }, { title: 'Old.Show.S01E03.1080p.WEB-DL-B' }], 'grab'),
  E('episode with every copy taken down', [{ title: 'Old.Show.S01E03.1080p.WEB-DL-A', allDead: true }], 'none', { takenDown: true }),
];

describe('fetch stress matrix', () => {
  it('two Play presses at once: one grab', async () => {
    w.add(55, { title: 'Old.Film.1952.2160p.WEB-DL-A' });
    const { pf } = make();
    await Promise.all([pf.searchAndGrab(FILM), pf.searchAndGrab(FILM)]);
    expect(w.grabbed.length).toBe(1);
  });
  for (const r of ROWS) {
    it(r.name, async () => {
      const added = r.rels.map((s) => ({ s, rel: w.add(r.item, s) }));
      const { out, notes } = await run(r.req);
      const want = added.filter((a) => a.s.want).map((a) => a.rel.guid);
      // never two grabs for one request
      expect(w.grabbed.length).toBeLessThanOrEqual(1);
      if (r.expect === 'grab') {
        expect(out.action, JSON.stringify(out)).toBe('grabbed');
        expect(w.grabbed.map((g) => g.guid)).toEqual(want);
      } else {
        expect(w.grabbed, JSON.stringify(out)).toHaveLength(0);
        const rungs = [...(out.rungs ?? []), ...notes.flat()];
        if (r.takenDown !== undefined) expect(rungs.includes(TAKEN_DOWN_RUNG), JSON.stringify(rungs)).toBe(r.takenDown);
        if (r.lqSkipped) expect(rungs).toContain(LQ_SKIPPED_RUNG);
        if (r.broken) expect(rungs).toContain(COPIES_BROKEN_RUNG);
      }
    });
  }
});

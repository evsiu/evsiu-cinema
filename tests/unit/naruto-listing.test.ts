// The copies Usenet lists for Naruto Shippuden S01E01 (NZBgeek through Sonarr, 26 Dec 2026). None is a 1080p web copy, so the anime profile
// refuses all twelve and the pick is the ladder's last step (best-available), where the French copies used to win.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CopySwap, requestFor } from '../../server/src/pipeline/copy-swap';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { SearchLadder, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
import { PROWLARR, SONARR, World } from '../pipeline/world';

const X265 = [{ id: 1, name: 'x265 (HD)' }];
const FRENCH = 'Naruto.Shippuden.E001.CUSTOM.MULTi.1080p.BluRay.x264-AMB3R';
/** quality, size in MB, name, custom formats; in Sonarr's order */
const LIST: [string, number, string, { id: number; name: string }[]?][] = [
  ['Bluray-1080p', 823, '[uP].Naruto.Shippuden-001.BDRip.1080p.x264.AAC.Multi'],
  ['WEBDL-480p', 419, '[Erai-raws].Naruto.Shippuuden-001.[480p.CR.WEB-DL.AVC.AAC][MultiSub][99D3EDE6]'],
  ['Bluray-1080p', 951, '[uP] Naruto Shippuden - 001 (BDRip 1080p x264 AC3 Multi)'],
  ['WEBDL-720p', 502, 'Naruto.Shippuden.2007.S01E01.MULTI.720p.WEB-DL.H264-2B1C'],
  ['DVD', 382, 'Naruto Shippuden 001x11 La discipula de una ninja medica [Spanish dual DVD+DVB][PowerChanel-grupoTS]'],
  ['Bluray-1080p', 1722, FRENCH],
  ['DVD', 218, 'Naruto.Shippuden.S01E01.DUBBED.DVDRiP.XviD-BiGGiESmaLLz'],
  ['WEBDL-480p', 122, 'Naruto.Shippuden.S01E01.Retour.au.pays.MULTi.432p.NF.WEB.AV1-THESYNDiCATE'],
  ['Bluray-1080p', 472, '[uP].Naruto.Shippuden-001.BDRip.1080p.x265.AAC.Multi', X265],
  ['HDTV-1080p', 122, 'Naruto.Shippuden.S01E01.Homecoming.Dual.Audio.1080p.HEVC.10bit.x265.ACC', X265],
  ['HDTV-720p', 102, '[AnimeRG].Naruto.Shippuden-001.[720p].[x265].[pseudo]', X265],
  ['HDTV-1080p', 483, '[ScarletSubs] Naruto Shippuuden - 01 (1080p) (x265)', X265],
];

describe('Naruto Shippuden S01E01 as Usenet has it', () => {
  let w: World;
  beforeEach(async () => { w = new World(); await w.start(); });
  afterEach(async () => { await w.stop(); });

  const fetchImpl = (async (u: string, i?: RequestInit) => {
    const path = new URL(String(u)).pathname;
    if (path === '/api/v3/series/7') return Response.json({ id: 7, title: 'Naruto Shippuden', tvdbId: 79824, tmdbId: 31910, monitored: true, seriesType: 'anime', originalLanguage: { id: 8, name: 'Japanese' } });
    if (path === '/api/v3/episode/103') return Response.json({ id: 103, monitored: true, absoluteEpisodeNumber: 1 });
    return w.fetchImpl(u as never, i as never);
  }) as typeof fetch;
  const list = (hasFile: boolean): void => {
    for (const [q, mb, title, customFormats] of LIST) {
      const r = w.add(103, { title, size: mb * 1_048_576, quality: { quality: { name: q } }, customFormats, rejected: true, approved: false, rejections: [`${q} is not wanted in profile`, ...(customFormats ? ['Custom Formats x265 (HD) have score -10000 below Series profile minimum 0'] : []), ...(hasFile ? ['Existing file on disk is of equal or higher preference: Bluray-1080p v1'] : [])] } as never);
      w.pushRejects.add(r.guid); // the profile refuses a pushed copy too
    }
  };
  const world = (indexer: boolean) => {
    if (indexer) w.addIndexer(1, 'NZBgeek');
    const t = w.triage();
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000, topWaitMs: 50 }, { prowlarr: PROWLARR, fetchImpl, budget: t.budget });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    return new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), triage: t.triage, search: hedge.hook(), ladder: new SearchLadder({ ...ladderConfigFromEnv({}), deadlineMs: 4000 }, { hedge, budgetOk: () => true }) });
  };
  const inst = { name: 'sonarr', kind: 'sonarr' as const, e: SONARR };
  const file = { app: 'sonarr', kind: 'sonarr' as const, parentId: 7, tmdbId: 31910, title: 'Naruto Shippuden', fileId: 900, path: '/tv/n.mkv', importedAt: 0, episodeIds: [103], label: 'Naruto Shippuden S01E01', episodes: [{ season: 1, episode: 1 }] };
  const got = (): string[] => w.grabbed.map((g) => w.releases.get(g.guid)!.title);

  it.each([['Sonarr answers first', false, 0], ['the indexer answers first, Sonarr late', true, 700]] as const)('Play, %s: a copy with subtitles for English readers, not a French one', async (_n, indexer, delay) => {
    list(false);
    w.searchDelayMs = delay;
    const r = await world(indexer).searchAndGrab(await requestFor(fetchImpl, inst, file, ['en']));
    expect(r.action).toBe('grabbed');
    expect(got()).toEqual(['[ScarletSubs] Naruto Shippuuden - 01 (1080p) (x265)']);
  }, 20_000);

  it.each([['Sonarr answers first', false, 0], ['the indexer answers first, Sonarr late', true, 700]] as const)('"Get another copy" of the French one, %s', async (_n, indexer, delay) => {
    list(true);
    w.searchDelayMs = delay;
    const pf = world(indexer);
    const dropped: number[] = [];
    const s = new CopySwap({
      lacking: async () => ['/jf/n.mkv'], fileFor: async () => file, releaseOf: async () => FRENCH,
      grab: async (f, from, yours, beforeGrab) => (await pf.searchAndGrab({ ...(await requestFor(fetchImpl, inst, f, yours)), swap: { from, beforeGrab } })).action === 'grabbed',
      drop: async (f) => { dropped.push(f.fileId); }, refill: async () => { throw new Error('no refill needed'); },
    });
    await s.start('jf-1', ['en']);
    await expect.poll(() => s.status('jf-1').status, { timeout: 15_000 }).not.toBe('working');
    expect([s.status('jf-1').status, dropped, got()]).toEqual(['ready', [900], ['[ScarletSubs] Naruto Shippuuden - 01 (1080p) (x265)']]);
  }, 20_000);
});

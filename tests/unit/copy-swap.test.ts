// "Get another copy" (server/src/pipeline/copy-swap.ts) with the real pre-filter against fake Sonarr, Prowlarr and Usenet: a friend's
// Naruto Shippuden S01E01, in French and Japanese with French subtitles, read by someone who reads English (26 Dec 2026).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CopySwap, requestFor, type CopySwapDeps } from '../../server/src/pipeline/copy-swap';
import type { LibFile } from '../../server/src/pipeline/healer';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { SearchLadder, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
import { lacksLanguage } from '../../shared/other-copy';
import { PROWLARR, SONARR, World } from '../pipeline/world';

const FR = 'Naruto.Shippuden.S01E01.MULTi.1080p.WEB.x264-FRGRP';
const EN = 'Naruto.Shippuden.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-GOOD';
const file = (over: Partial<LibFile> = {}): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 7, tmdbId: 31910, title: 'Naruto Shippuden', fileId: 900, path: '/tv/Naruto Shippuden/S01E01.mkv', importedAt: 0, episodeIds: [103], label: 'Naruto Shippuden S01E01', episodes: [{ season: 1, episode: 1 }], ...over });

describe('is there nothing in the viewer’s language?', () => {
  it.each([
    [['fr', 'ja'], ['fr'], ['en'], true],
    [['fr', 'ja'], ['fr', 'en'], ['en'], false], // English subtitles
    [['ja', 'en'], [], ['en'], false], // English sound
    [['jpn'], ['eng'], ['en'], false], // 3-letter tags
    [['pt-br'], [], ['pt'], false],
    [['ja'], [], ['en'], true],
    [['und'], ['fr'], ['en'], false], // sound unknown: can't tell
    [[], [], ['en'], false],
    [['es'], [], ['en', 'es'], false],
    [['es'], [], [], false],
  ] as const)('%j + %j for %j: %s', (a, s, y, want) => expect(lacksLanguage([...a], [...s], [...y])).toBe(want));
});

describe('the search and the swap', () => {
  let w: World;
  let dropped: number[];
  beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); dropped = []; });
  afterEach(async () => { await w.stop(); });

  // Sonarr's own answers for the title; everything else is the fake world
  const fetchImpl = (async (u: string, i?: RequestInit) => {
    const path = new URL(String(u)).pathname;
    if (path === '/api/v3/series/7') return Response.json({ id: 7, title: 'Naruto Shippuden', tvdbId: 79824, tmdbId: 31910, monitored: true, seriesType: 'anime', originalLanguage: { id: 8, name: 'Japanese' } });
    if (path === '/api/v3/episode/103') return Response.json({ id: 103, monitored: true, absoluteEpisodeNumber: 1 });
    return w.fetchImpl(u as never, i as never);
  }) as typeof fetch;
  function swap(over: Partial<CopySwapDeps> = {}, checkBreaks = false) {
    const t = w.triage();
    if (checkBreaks) t.triage.select = async () => { throw new Error('no connection'); };
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000, topWaitMs: 50 }, { prowlarr: PROWLARR, fetchImpl, budget: t.budget });
    const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const notes: string[] = [];
    const pf = new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), triage: t.triage, search: hedge.hook(), ladder: new SearchLadder({ ...ladderConfigFromEnv({}), deadlineMs: 2000 }, { hedge, budgetOk: () => true }), notFound: { note: (k: string) => notes.push(k), forget: () => undefined } as never });
    const inst = { name: 'sonarr', kind: 'sonarr' as const, e: SONARR };
    const s = new CopySwap({
      lacking: async () => ['/jf/S01E01.mkv'],
      fileFor: async () => file(),
      releaseOf: async () => FR,
      grab: async (f, from, yours, beforeGrab) => (await pf.searchAndGrab({ ...(await requestFor(fetchImpl, inst, f, yours)), swap: { from, beforeGrab } })).action === 'grabbed',
      drop: async (f) => { expect(w.grabbed).toHaveLength(0); dropped.push(f.fileId); },
      refill: async (f, yours) => pf.searchAndGrab(await requestFor(fetchImpl, inst, f, yours)),
      ...over,
    });
    return { s, notes };
  }
  const run = async (s: CopySwap) => {
    expect((await s.start('jf-1', ['en'])).status).toBe('working');
    await expect.poll(() => s.status('jf-1').status, { timeout: 9000 }).not.toBe('working');
    return s.status('jf-1');
  };

  it('a copy for English readers exists: the French file goes out, then that copy is grabbed', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    expect(await run(swap().s)).toEqual({ status: 'ready', done: 1, total: 1 });
    expect(dropped).toEqual([900]);
    expect(w.grabbed).toHaveLength(1);
    expect(w.grabbed[0]!.guid).toMatch(/\/2$/); // the second one listed, ours
  });
  it('Sonarr turns the good copy down only because a file exists: still taken', async () => {
    w.add(103, { title: EN, approved: false, rejected: true, rejections: ['Existing file on disk is of equal or higher preference: WEBDL-1080p v1'] });
    expect((await run(swap().s)).status).toBe('ready');
  });
  it('only French copies, or only ones that are gone: the file stays, and the title is not marked as missing', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: FR.replace('FRGRP', 'OTHER').replace('MULTi', 'FRENCH') });
    w.add(103, { title: EN, allDead: true });
    const { s, notes } = swap();
    expect(await run(s)).toEqual({ status: 'failed', done: 0, total: 1 });
    expect([dropped, w.grabbed, notes]).toEqual([[], [], []]);
  });
  it('the check of the copies breaks: the file stays, nothing is grabbed unchecked', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    expect((await run(swap({}, true).s)).status).toBe('failed');
    expect([dropped, w.grabbed]).toEqual([[], []]);
  });
  it('a DVD copy never replaces a 1080p one', async () => {
    w.add(103, { title: 'Naruto.Shippuden.S01E01.480p.DVDRip-OLD' });
    expect((await run(swap().s)).status).toBe('failed');
    expect(dropped).toEqual([]);
  });
  it('the library can’t take the file out (its drive is away): nothing is grabbed', async () => {
    w.add(103, { title: EN });
    expect((await run(swap({ drop: async () => { throw new Error('mount down'); } }).s)).status).toBe('failed');
    expect(w.grabbed).toEqual([]);
  });

  it('a show: every episode with the problem, one after another; a file with two episodes stays; a second press joins the first', async () => {
    const order: string[] = [];
    const refilled: string[] = [];
    const { s } = swap({
      lacking: async () => ['a', 'b', 'c', 'd'],
      fileFor: async (p) => (p === 'c' ? file({ label: p, episodeIds: [1, 2] }) : file({ label: p })),
      drop: async () => undefined,
      grab: async (f, _from, _y, beforeGrab) => { order.push(f.label); await beforeGrab(); return f.label !== 'b'; },
      refill: async (f) => { refilled.push(f.label); },
    });
    void s.start('jf-1', ['en']);
    expect(await run(s)).toEqual({ status: 'ready', done: 2, total: 4 });
    expect(order).toEqual(['a', 'b', 'd']);
    expect(refilled).toEqual(['b']); // its file was already out: the normal search fills the gap
  });
});

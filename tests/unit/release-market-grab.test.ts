// The copy that is really fetched when a French one leads the list (release-market.ts), through the real pre-filter with fake Sonarr,
// Prowlarr and Usenet. The friend's case, 26 Dec 2026: Naruto Shippuden S01E01, a reader of English.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { ReleaseLedger, ledgerConfigFromEnv } from '../../server/src/pipeline/release-ledger';
import { ResolveAhead, resolveConfigFromEnv } from '../../server/src/pipeline/resolve-ahead';
import { SearchLadder, ladderConfigFromEnv } from '../../server/src/pipeline/search-ladder';
import { PROWLARR, SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); w.addIndexer(1, 'NZBgeek'); });
afterEach(async () => { await w.stop(); });

const FR = 'Naruto.Shippuden.S01E01.MULTi.1080p.WEB.x264-FRGRP';
const EN = 'Naruto.Shippuden.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-GOOD';
const SD = 'Naruto.Shippuden.S01E01.480p.DVDRip-OLD';
const REQ: PrefilterRequest = { kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Naruto Shippuden S01E01', ledgerScope: 'tmdb:31910', season: 1, episode: 1, ids: { tvdbId: 79824, title: 'Naruto Shippuden', anime: true, absolute: 1 }, bothAudio: true, lang: { original: 'Japanese', yours: ['en'] } };

function build(o: { ledger?: ReleaseLedger; fetchImpl?: typeof fetch } = {}) {
  const fetchImpl = o.fetchImpl ?? w.fetchImpl;
  const t = w.triage();
  const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), afterMs: 100, deadlineMs: 400, perIndexerMs: 2000, topWaitMs: 50 }, { prowlarr: PROWLARR, fetchImpl, budget: t.budget });
  const ladder = new SearchLadder({ ...ladderConfigFromEnv({}), deadlineMs: 6000 }, { hedge, budgetOk: () => true });
  const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  return { t, hedge, pf: new ReleasePrefilter(cfg, { fetchImpl, memory: new DeadReleaseMemory(cfg), triage: t.triage, ladder, search: hedge.hook(), ...(o.ledger ? { ledger: o.ledger } : {}) }) };
}
const got = async (req: PrefilterRequest = REQ, o: Parameters<typeof build>[0] = {}) => (await build(o).pf.searchAndGrab(req)).picked?.title;

describe('a French copy leads the list, the viewer reads English', () => {
  it('ours is fetched, even when its check answers later', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN, nzbDelayMs: 700 });
    expect(await got()).toBe(EN);
    expect(w.grabbed).toHaveLength(1);
  });
  it('the French group imported other episodes here before: still ours, and the French copy is not simply pushed back', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    const ledger = new ReleaseLedger(ledgerConfigFromEnv({}));
    ledger.markGood('sonarr', 'tmdb:31910', 'S01E01', FR, { src: 'verify', verified: true });
    ledger.markGood('sonarr', 'tmdb:31910', 'S01E02', FR.replace('E01', 'E02'), { src: 'verify', verified: true });
    expect(await got(REQ, { ledger })).toBe(EN);
  });
  it('ours was taken down: the French one, never nothing', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN, allDead: true });
    expect(await got()).toBe(FR);
  });
  it('only French by its ID: a copy listed under another name is looked for first, and taken', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: 'Naruto.Shippuuden.S01E01.1080p.WEB-DL-GOOD', nameOnly: 'Shippuuden' });
    expect(await got({ ...REQ, ids: { ...REQ.ids, alt: ['Naruto Shippuuden'] } })).toBe('Naruto.Shippuuden.S01E01.1080p.WEB-DL-GOOD');
  });
  it('only French and a DVD copy: the French 1080p (its subtitles get translated)', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: SD });
    expect(await got()).toBe(FR);
  });
  it('nothing but French copies: one of them, also for a request that returns at once', async () => {
    w.add(103, { title: FR });
    expect(await got()).toBe(FR);
    w.grabbed.length = 0;
    const bg = await build().pf.searchAndGrab({ ...REQ, background: true, noteKey: 'n' });
    expect(bg).toMatchObject({ handled: true, action: 'ladder-running' });
    await expect.poll(() => w.grabbed.length, { timeout: 8000 }).toBe(1);
  });
  it('a caller that does not know the language (replacing a broken file): Sonarr is asked', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    const fetchImpl = (async (u: string, i?: RequestInit) => (/\/api\/v3\/series\/7(\?|$)/.test(String(u)) ? new Response(JSON.stringify({ id: 7, seriesType: 'anime', originalLanguage: { id: 8, name: 'Japanese' } })) : w.fetchImpl(u as never, i as never))) as typeof fetch;
    expect(await got({ ...REQ, lang: undefined, bothAudio: undefined }, { fetchImpl })).toBe(EN);
  });
  it('a French household, or French picked for the title: the French copy stays first', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    expect(await got({ ...REQ, lang: { original: 'Japanese', yours: ['fr'] } })).toBe(FR);
    w.grabbed.length = 0;
    expect(await got({ ...REQ, itemId: 103, lang: { original: 'Japanese', want: 'fr', yours: ['en'] } })).toBe(FR);
  });
  it('looked up before Play: ours', async () => {
    w.add(103, { title: FR });
    w.add(103, { title: EN });
    const { hedge, t } = build();
    const ra = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: t.triage });
    expect((await ra.resolve({ key: 'tv:31910:1:1', profile: 'p', reason: 'title-open', label: 'Naruto', query: { kind: 'tv', tvdbId: 79824, season: 1, episode: 1 }, anime: true, lang: REQ.lang })).pick?.title).toBe(EN);
  });
});

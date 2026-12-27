// Release ranking (server/src/pipeline/release-rank.ts): Prowlarr hits in the arr's order, more audio languages only when nothing is lost.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReleaseRanker, arrOrder, carriesLanguage, hardcodedSubs, langCode, preferLanguage, rankConfigFromEnv, releaseVariants, toRankProfile, type RankRow } from '../../server/src/pipeline/release-rank';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { ResolveAhead, resolveConfigFromEnv, type ResolveRequest } from '../../server/src/pipeline/resolve-ahead';
import { PROWLARR, RADARR, SONARR, World } from '../pipeline/world';

// a small "Best available (4K first)": WEB 1080p < WEB 2160p, TRaSH-like scores
const PROFILE = {
  id: 9,
  name: 'Best available (4K first)',
  minFormatScore: 0,
  items: [
    { quality: { id: 1, name: 'HDTV-720p' }, allowed: false },
    { name: 'WEB 1080p', allowed: true, items: [{ quality: { id: 3, name: 'WEBDL-1080p' } }, { quality: { id: 15, name: 'WEBRip-1080p' } }] },
    { quality: { id: 7, name: 'Bluray-1080p' }, allowed: true },
    { name: 'WEB 2160p', allowed: true, items: [{ quality: { id: 18, name: 'WEBDL-2160p' } }, { quality: { id: 17, name: 'WEBRip-2160p' } }] },
  ],
  formatItems: [
    { format: 1, score: 3000 }, // DD+ ATMOS
    { format: 2, score: 1700 }, // WEB Tier 01
    { format: 3, score: 25 }, // Multi-audio
    { format: 4, score: 500 }, // HDR
    { format: 5, score: -10000 }, // Language: Not Original
    { format: 6, score: -10000 }, // x265 (HD)
    { format: 7, score: 75 }, // AMZN
    { format: 8, score: 1750 }, // DD+
    { format: 9, score: 1800 }, // HD Bluray Tier 01
  ],
};
const FORMATS = [
  { id: 1, name: 'DD+ ATMOS', specifications: [{ implementation: 'ReleaseTitleSpecification' }] },
  { id: 2, name: 'WEB Tier 01', specifications: [{ implementation: 'ReleaseGroupSpecification' }] },
  { id: 3, name: 'Multi-audio', specifications: [{ implementation: 'ReleaseTitleSpecification' }] },
  { id: 4, name: 'HDR', specifications: [{ implementation: 'ReleaseTitleSpecification' }] },
  { id: 5, name: 'Language: Not Original', specifications: [{ implementation: 'LanguageSpecification' }] },
  { id: 6, name: 'x265 (HD)', specifications: [{ implementation: 'ReleaseTitleSpecification' }, { implementation: 'ResolutionSpecification' }] },
  { id: 7, name: 'AMZN', specifications: [{ implementation: 'ReleaseTitleSpecification' }] },
  { id: 8, name: 'DD+', specifications: [{ implementation: 'ReleaseTitleSpecification' }] },
  { id: 9, name: 'HD Bluray Tier 01', specifications: [{ implementation: 'ReleaseGroupSpecification' }] },
];
const P = toRankProfile(PROFILE, FORMATS);

/** what the arr's GET /api/v3/parse answers for a title (a model of its parser + custom formats, good enough for these titles) */
function parseOf(title: string): { parsedMovieInfo: { quality: { quality: { id: number; name: string } } }; customFormats: { id: number }[] } {
  const t = title.toLowerCase();
  const uhd = /2160p/.test(t);
  const bluray = /bluray/.test(t);
  const rip = /webrip/.test(t);
  const q = bluray ? { id: 7, name: 'Bluray-1080p' } : uhd ? (rip ? { id: 17, name: 'WEBRip-2160p' } : { id: 18, name: 'WEBDL-2160p' }) : rip ? { id: 15, name: 'WEBRip-1080p' } : { id: 3, name: 'WEBDL-1080p' };
  const cf: number[] = [];
  if (/atmos/.test(t)) cf.push(1);
  else if (/ddp|dd\+/.test(t)) cf.push(8);
  if (/-(?:flux|ntb)$/.test(t)) cf.push(2);
  if (/-(?:pignus)$/.test(t)) cf.push(9);
  if (/multi|dual/.test(t)) cf.push(3);
  if (/hdr|dv/.test(t)) cf.push(4);
  if (/x265/.test(t) && !uhd) cf.push(6);
  if (/amzn/.test(t)) cf.push(7);
  cf.push(5); // "Language: Not Original" fires for every unmatched title: must not count
  return { parsedMovieInfo: { quality: { quality: q } }, customFormats: cf.map((id) => ({ id })) };
}

function fakeArr(o: { parseDelayMs?: number; down?: boolean } = {}) {
  const calls: string[] = [];
  const f = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    calls.push(u.pathname);
    if (o.down) throw new Error('ECONNREFUSED');
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/api/v3/qualityprofile') return json([{ id: 4, name: 'HD-1080p', items: [] }, PROFILE]);
    if (u.pathname === '/api/v3/customformat') return json(FORMATS);
    if (u.pathname === '/api/v3/parse') {
      if (o.parseDelayMs) await new Promise((r) => setTimeout(r, o.parseDelayMs));
      return json(parseOf(u.searchParams.get('title') ?? ''));
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

const mkRanker = (f: typeof fetch, env: Record<string, string> = {}) => new ReleaseRanker(rankConfigFromEnv(env as never), { fetchImpl: f, arrs: () => ({ radarr: RADARR, sonarr: SONARR }) });
const titles = (l: { title?: string | null }[]) => l.map((x) => x.title);

describe('audio languages in a release name', () => {
  it('normalises codes and names', () => {
    expect(langCode('spa')).toBe('es');
    expect(langCode('Spanish')).toBe('es');
    expect(langCode('eng')).toBe('en');
    expect(langCode('ja')).toBe('ja');
    expect(langCode('Japanese')).toBe('ja');
    expect(langCode('')).toBeUndefined();
    expect(langCode('orig')).toBeUndefined();
  });
  it('tells whether a release carries a language: named tracks, Dual audio = original + English, MULTi = original + French, untagged = original', () => {
    expect(carriesLanguage('Film.2023.1080p.BluRay.ITA.ENG.SPA.DTS-HD.x264-GRP', [], 'es', 'en')).toBe(true);
    expect(carriesLanguage('Sousou.no.Frieren.S01E01.1080p.WEB.Dual-Audio.AAC-GRP', [], 'en', 'ja')).toBe(true);
    expect(carriesLanguage('Sousou.no.Frieren.S01E01.1080p.WEB.AAC-SubsPlease', [], 'en', 'ja')).toBe(false);
    expect(carriesLanguage('Dune.Part.Two.2024.MULTi.2160p.WEB-DL.H265-FW', [], 'fr', 'en')).toBe(true);
    expect(carriesLanguage('Dune.Part.Two.2024.2160p.WEB-DL.H265-FLUX', [], 'en', 'en')).toBe(true);
    expect(carriesLanguage('Dune.Part.Two.2024.2160p.WEB-DL.H265-FLUX', [], 'es', 'en')).toBe(false);
    expect(carriesLanguage('The.French.Dispatch.2021.1080p.WEB-DL-GRP', [], 'fr', 'en')).toBe(false); // French is the title, not a track
    expect(carriesLanguage('Show.S01E01.1080p.WEB-DL.SPA-SUB-GRP', [], 'es', 'en')).toBe(false); // subtitles are not audio
    expect(carriesLanguage('Film.2023.1080p.WEB-DL-GRP', ['Spanish'], 'es', 'en')).toBe(true); // the arr's parser
  });
});

describe('burned-in subtitles', () => {
  it("flags Radarr's hardcoded-sub tags after the year / episode marker, never soft ones", () => {
    for (const t of ['Film.2024.1080p.HC.WEB-DL-GRP', 'Film.2024.KORSUB.1080p.HDRip-GRP', 'Film.2024.1080p.WEB.HardSub.x264-GRP', 'Show.S01E01.720p.HCSUBS-GRP', 'Film.2024.1080p.Hardcoded.Subs-GRP', 'Film.2024.720p.WEBRip.Subbed-GRP']) expect(hardcodedSubs(t)).toBe(true);
    for (const t of ['Film.2024.2160p.WEB-DL.DDP5.1-FLUX', 'Film.2024.1080p.WEB-DL.MULTi-SUBS-GRP', 'Film.2024.1080p.WEB-DL.ESubs-GRP', 'Film.2024.1080p.SOFTSUBS-GRP', 'Show.S01E01.1080p.WEB-DL.ENG-SUB-GRP', 'HC.Film.2024.1080p.WEB-DL-GRP']) expect(hardcodedSubs(t)).toBe(false);
  });
});

describe('the profile and the arr order', () => {
  it('reads positions worst-first (groups share one), skips qualities not allowed, marks language / size formats as item-dependent', () => {
    expect(P.order.get(1)).toBeUndefined();
    expect(P.order.get(3)).toBe(P.order.get(15));
    expect(P.order.get(18)!).toBeGreaterThan(P.order.get(7)!);
    expect(P.formats.get(5)!.itemDependent).toBe(true);
    expect(P.formats.get(1)!.itemDependent).toBe(false);
  });

  const row = (idx: number, title: string, size?: number): RankRow<{ title: string }> => {
    const p = parseOf(title);
    return { item: { title }, idx, qualityId: p.parsedMovieInfo.quality.quality.id, qualityName: p.parsedMovieInfo.quality.quality.name, formatIds: p.customFormats.map((c) => c.id), size };
  };

  it('quality first (4K before 1080p, whatever the rough order said), then score; the language format of an unmatched title does not count', () => {
    const rows = [row(0, 'M.2024.1080p.AMZN.WEB-DL.DDP5.1.Atmos-NTb'), row(1, 'M.2024.2160p.WEB-DL.DV.HDR.DDP5.1.Atmos-FLUX'), row(2, 'M.2024.2160p.WEB-DL.HDR-NOGRP')];
    expect(arrOrder(rows, P).map((r) => r.idx)).toEqual([1, 2, 0]);
  });

  it('the original language (or none asked) changes nothing: a bigger MULTi file is not preferred any more', () => {
    const rows = [row(0, 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', 20e9), row(1, 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', 21e9)];
    expect(preferLanguage(rows, undefined).promoted).toBeUndefined();
    expect(preferLanguage(rows, { want: 'eng', original: 'English' }).promoted).toBeUndefined();
    expect(preferLanguage(rows, { want: 'spa' }).promoted).toBeUndefined(); // original unknown: never guess
  });

  it("another language picked: releases that carry it go first, each group in the arr's order; none carries it = no change", () => {
    const rows = [row(0, 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX'), row(1, 'M.2024.1080p.WEB-DL.SPA.DDP5.1-GRP'), row(2, 'M.2024.2160p.WEB-DL.ENG.SPA.DDP5.1.DV.HDR-GRP'), row(3, 'M.2024.1080p.WEB-DL-NTb')];
    const out = preferLanguage(rows, { want: 'es', original: 'English' });
    expect(out.rows.map((r) => r.idx)).toEqual([1, 2, 0, 3]);
    expect(out.promoted?.idx).toBe(1);
    expect(preferLanguage(rows, { want: 'de', original: 'English' }).promoted).toBeUndefined();
  });

  it('a dialect wish: LATINO before an untagged Spanish name before CASTELLANO is not demoted; Cantonese never takes MANDARIN', () => {
    const rows = [row(0, 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX'), row(1, 'M.2024.2160p.WEB-DL.SPANISH.DDP5.1-GRP'), row(2, 'M.2024.1080p.WEB-DL.LATINO.DDP5.1-GRP'), row(3, 'M.2024.1080p.WEB-DL.CASTELLANO-GRP')];
    expect(preferLanguage(rows, { want: 'es-419', original: 'English' }).rows.map((r) => r.idx)).toEqual([2, 1, 3, 0]);
    expect(preferLanguage(rows, { want: 'es', original: 'English' }).promoted?.idx).toBe(1); // no variant wished: the fastest Spanish
    const zh = [row(0, 'M.2024.2160p.WEB-DL.DDP5.1-FLUX'), row(1, 'M.2024.1080p.WEB-DL.MANDARIN.CHINESE.AAC-GRP'), row(2, 'M.2024.1080p.WEB-DL.CANTONESE.CHINESE.AAC-GRP')];
    expect(preferLanguage(zh, { want: 'zh-yue', original: 'English' }).rows.map((r) => r.idx)).toEqual([2, 0, 1]);
    expect(langCode('es-419')).toBe('es');
    expect(langCode('cn')).toBe('zh');
    expect(releaseVariants('Film.2020.1080p.BluRay.VFQ.FRENCH.x264-GRP')).toEqual(new Set(['fr-ca']));
    expect(releaseVariants('Cast.Away.2000.1080p.BluRay.x264-GRP').size).toBe(0); // a word in the film's name is not a tag
  });
});

describe('ReleaseRanker', () => {
  it('ranks Prowlarr hits by the arr\'s own parse, profile fetched once and titles cached', async () => {
    const a = fakeArr();
    const r = mkRanker(a.f);
    const hits = [{ title: 'M.2024.1080p.WEB-DL.DDP5.1-NTb', size: 3e9 }, { title: 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', size: 21e9 }, { title: 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', size: 20e9 }];
    const out = await r.rank('radarr', hits);
    expect(titles(out.list)).toEqual(['M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', 'M.2024.1080p.WEB-DL.DDP5.1-NTb']); // 4K first, then the arr's score (FLUX tier), no MULTi bonus
    expect(out.promoted).toBeUndefined();
    await r.rank('radarr', hits);
    expect(a.calls.filter((c) => c === '/api/v3/parse')).toHaveLength(3);
    expect(a.calls.filter((c) => c === '/api/v3/qualityprofile')).toHaveLength(1);
  });

  it('fails open: the arr down or RELEASE_RANK=off = the order as found', async () => {
    const hits = [{ title: 'M.2024.1080p.WEB-DL-A' }, { title: 'M.2024.2160p.WEB-DL.HDR-B' }];
    expect(titles((await mkRanker(fakeArr({ down: true }).f).rank('radarr', hits)).list)).toEqual(titles(hits));
    expect(titles((await mkRanker(fakeArr().f, { RELEASE_RANK: 'off' }).rank('radarr', hits)).list)).toEqual(titles(hits));
  });

  it('a slow parse costs at most the deadline; what was not parsed keeps its place after the parsed ones', async () => {
    const r = mkRanker(fakeArr({ parseDelayMs: 400 }).f, { RANK_DEADLINE_MS: '150' });
    const t0 = Date.now();
    const hits = [{ title: 'M.2024.1080p.WEB-DL-A' }, { title: 'M.2024.2160p.WEB-DL.HDR-B' }];
    const out = await r.rank('radarr', hits);
    expect(Date.now() - t0).toBeLessThan(400);
    expect(titles(out.list)).toEqual(titles(hits));
  });

  it("the arr's own list: its order stands; a picked language that is not the original moves its releases first", async () => {
    const r = mkRanker(fakeArr().f);
    const lead = { title: 'S.S01E01.2160p.AMZN.WEB-DL.DDP5.1-NTb', size: 2e9, languages: [{ name: 'English' }] };
    const dub = { title: 'S.S01E01.1080p.WEB-DL.DDP5.1-GRP', size: 2e9, languages: [{ name: 'Spanish' }, { name: 'English' }] };
    expect(titles((await r.preferLanguages('sonarr', [lead, dub])).list)).toEqual([lead.title, dub.title]);
    expect(titles((await r.preferLanguages('sonarr', [lead, dub], { lang: { want: 'en', original: 'English' } })).list)).toEqual([lead.title, dub.title]);
    const out = await r.preferLanguages('sonarr', [lead, dub], { lang: { want: 'spa', original: 'English' } });
    expect(titles(out.list)).toEqual([dub.title, lead.title]);
    expect(out.promoted).toBe(dub.title);
  });
});

describe('resolve-ahead with the ranker (live wiring)', () => {
  let w: World;
  beforeEach(async () => { w = new World(); await w.start(); });
  afterEach(async () => { await w.stop(); });
  const budget = () => new SharedIndexerBudget({ config: () => ({ total: 1000, consumers: { user: { priority: 0, reserve: 0, cap: 1000 }, research: { priority: 1, reserve: 0, cap: 1 }, heal: { priority: 1, reserve: 0, cap: 1 }, prober: { priority: 2, reserve: 0, cap: 1 }, audit: { priority: 2, reserve: 0, cap: 1 }, keeper: { priority: 2, reserve: 0, cap: 1 }, findable: { priority: 3, reserve: 0, cap: 1 }, resolve: { priority: 3, reserve: 0, cap: 100 }, canary: { priority: 3, reserve: 0, cap: 1 } } }) });
  const REQ: ResolveRequest = { key: 'tv:5:1:3', profile: 'edison', reason: 'title-open', label: 'Avatar S01E03', query: { kind: 'tv', tvdbId: 99, season: 1, episode: 3 } };

  it('verifies the 4K release the profile wants first, not the 1080p one the rough order put first (9 Dec)', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL.DDP5.1-NTb', indexerId: 1 });
    w.add(103, { title: 'Avatar.S01E03.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', indexerId: 1 });
    const arr = fakeArr();
    const f = (async (input: string | URL | Request, init?: RequestInit) => (/^http:\/\/(?:sonarr|radarr)/.test(String(input)) && /\/api\/v3\/(?:parse|qualityprofile|customformat)/.test(String(input)) ? arr.f(input, init) : w.fetchImpl(input, init))) as typeof fetch;
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: budget() });
    const before = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: w.triage().triage });
    expect((await before.resolve(REQ)).pick?.title).toContain('1080p');
    const after = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: w.triage().triage, ranker: mkRanker(f) });
    expect((await after.resolve({ ...REQ, key: 'tv:5:1:3b' })).pick?.title).toContain('2160p');
  });
});

describe('a copy the profile refuses for its score', () => {
  const row = (title: string, qualityId: number, formatIds: number[], idx: number): RankRow<{ title: string }> => ({ item: { title }, idx, qualityId, formatIds });
  it('goes behind every copy it takes, also from a better quality (Prisoners: a 2160p AI upscale led, 26 Dec 2026)', () => {
    const out = arrOrder([row('upscale 2160p', 18, [6, 4], 0), row('real 1080p', 7, [], 1), row('real 2160p', 18, [], 2)], P);
    expect(out.map((r) => r.item.title)).toEqual(['real 2160p', 'real 1080p', 'upscale 2160p']);
  });
  it('is still there when nothing else is, in the arr\'s order, and before names nobody could read', () => {
    const unread: RankRow<{ title: string }> = { item: { title: 'unread' }, idx: 0, formatIds: [] };
    expect(arrOrder([unread, row('b 1080p', 7, [6], 1), row('a 2160p', 18, [6], 2)], P).map((r) => r.item.title)).toEqual(['a 2160p', 'b 1080p', 'unread']);
  });
});

// Release ranking (server/src/pipeline/release-rank.ts): Prowlarr hits in the arr's order, more audio languages only when nothing is lost.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReleaseRanker, arrOrder, audioLanguageCount, preferMoreLanguages, rankConfigFromEnv, toRankProfile, type RankRow } from '../../server/src/pipeline/release-rank';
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
const CFG = rankConfigFromEnv({});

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
  it('counts named languages after the year / episode marker, MULTi and Dual audio as at least two, subtitles not at all', () => {
    expect(audioLanguageCount('Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.H.265-FLUX')).toBe(1);
    expect(audioLanguageCount('Dune.Part.Two.2024.MULTi.2160p.WEB-DL.H265-FW')).toBe(2);
    expect(audioLanguageCount('Spider-Man.2026.2160p.UHD.BluRay.TrueHD.Atmos.7.1.DV.x265-TRUNKS.DUAL-AFLA')).toBe(2);
    expect(audioLanguageCount('Film.2023.1080p.BluRay.ITA.ENG.SPA.DTS-HD.x264-GRP')).toBe(3);
    expect(audioLanguageCount('Film.2023.German.DL.1080p.WEB.h264-GRP')).toBe(2);
    expect(audioLanguageCount('The.French.Dispatch.2021.1080p.WEB-DL-GRP')).toBe(1); // French is the title, not a track
    expect(audioLanguageCount('Show.S01E01.1080p.WEB-DL.MULTi-SUBS-GRP')).toBe(1);
    expect(audioLanguageCount('Show.S01E01.1080p.WEB-DL.ENG-SUB-GRP')).toBe(1);
    expect(audioLanguageCount('Show.S01E01.1080p.WEB-DL.DDP5.1-NTb')).toBe(1); // "-DL" is not German.DL
    expect(audioLanguageCount('Sousou.no.Frieren.S01E01.1080p.WEB.Dual-Audio.AAC-GRP')).toBe(2);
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
    return { item: { title }, idx, qualityId: p.parsedMovieInfo.quality.quality.id, qualityName: p.parsedMovieInfo.quality.quality.name, formatIds: p.customFormats.map((c) => c.id), size, langs: audioLanguageCount(title) };
  };

  it('quality first (4K before 1080p, whatever the rough order said), then score; the language format of an unmatched title does not count', () => {
    const rows = [row(0, 'M.2024.1080p.AMZN.WEB-DL.DDP5.1.Atmos-NTb'), row(1, 'M.2024.2160p.WEB-DL.DV.HDR.DDP5.1.Atmos-FLUX'), row(2, 'M.2024.2160p.WEB-DL.HDR-NOGRP')];
    expect(arrOrder(rows, P).map((r) => r.idx)).toEqual([1, 2, 0]);
  });

  it('more languages first at the same quality with equal sound: a MULTi WEB-DL beats a Tier 01 one (same untouched stream)', () => {
    const rows = [row(0, 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', 20e9), row(1, 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', 21e9)];
    const out = preferMoreLanguages(rows, P, CFG, { skipItemDependent: true });
    expect(out.promoted?.idx).toBe(1);
  });

  it('never at a quality cost: worse sound, lower resolution, a penalised format, a smaller file, or an encode far below the leader', () => {
    const lead = row(0, 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', 20e9);
    const keep = (b: RankRow<{ title: string }>) => preferMoreLanguages([lead, b], P, CFG, { skipItemDependent: true }).promoted;
    expect(keep(row(1, 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.DV.HDR-FW', 21e9))).toBeUndefined(); // DD+ without Atmos
    expect(keep(row(1, 'M.2024.MULTi.1080p.WEB-DL.DDP5.1.Atmos-FW', 21e9))).toBeUndefined(); // 1080p
    expect(keep(row(1, 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos-FW', 21e9))).toBeUndefined(); // no HDR
    expect(keep(row(1, 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', 15e9))).toBeUndefined(); // lower bitrate
    const blu = row(0, 'M.2024.1080p.BluRay.DDP5.1-PiGNUS', 12e9);
    expect(preferMoreLanguages([blu, row(1, 'M.2024.MULTi.1080p.BluRay.DDP5.1-NOGRP', 13e9)], P, CFG, { skipItemDependent: true }).promoted).toBeUndefined(); // encode: tier gap 1800
    const x265 = row(0, 'M.2024.1080p.WEB-DL.DDP5.1-NTb', 3e9);
    expect(preferMoreLanguages([x265, row(1, 'M.2024.MULTi.1080p.WEB-DL.DDP5.1.x265-FW', 4e9)], P, CFG, { skipItemDependent: true }).promoted).toBeUndefined(); // x265 (HD) penalty
  });
});

describe('ReleaseRanker', () => {
  it('ranks Prowlarr hits by the arr\'s own parse, profile fetched once and titles cached', async () => {
    const a = fakeArr();
    const r = mkRanker(a.f);
    const hits = [{ title: 'M.2024.1080p.WEB-DL.DDP5.1-NTb', size: 3e9 }, { title: 'M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', size: 21e9 }, { title: 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', size: 20e9 }];
    const out = await r.rank('radarr', hits);
    expect(titles(out.list)).toEqual(['M.2024.MULTi.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FW', 'M.2024.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR-FLUX', 'M.2024.1080p.WEB-DL.DDP5.1-NTb']);
    expect(out.promoted).toContain('MULTi');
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

  it("the arr's own list: its order stands unless a release with more languages loses nothing", async () => {
    const r = mkRanker(fakeArr().f);
    const arr = (title: string, size: number) => { const p = parseOf(title); return { title, size, quality: p.parsedMovieInfo.quality, customFormats: p.customFormats.filter((c) => c.id !== 5) }; };
    const lead = arr('S.S01E01.1080p.AMZN.WEB-DL.DDP5.1-NTb', 2e9);
    const multi = arr('S.S01E01.MULTi.1080p.AMZN.WEB-DL.DDP5.1-FW', 2.3e9);
    const worse = arr('S.S01E01.MULTi.1080p.WEB-DL-FW', 2.3e9);
    expect(titles((await r.preferLanguages('sonarr', [lead, worse])).list)).toEqual([lead.title, worse.title]);
    expect(titles((await r.preferLanguages('sonarr', [lead, worse, multi])).list)).toEqual([multi.title, lead.title, worse.title]);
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

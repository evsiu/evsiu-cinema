// Anime with Japanese + English audio (Edison, 22 Dec 2026: "Both, if quality is equal"): release-rank.ts preferBoth and the places it runs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReleaseRanker, dubOnly, hasBothAudio, isJapaneseAnime, preferBothAudio, preferTheatrical, rankConfigFromEnv, toRankProfile, type RankRow } from '../../server/src/pipeline/release-rank';
import { DeadReleaseMemory, ReleasePrefilter, prefilterConfigFromEnv, type PrefilterRequest } from '../../server/src/pipeline/release-prefilter';
import { HedgedSearch, hedgeConfigFromEnv } from '../../server/src/pipeline/hedged-search';
import { ResolveAhead, resolveConfigFromEnv, type ResolveRequest } from '../../server/src/pipeline/resolve-ahead';
import { PROWLARR, RADARR, SONARR, World } from '../pipeline/world';

const web1080 = { name: 'WEB 1080p', allowed: true, items: [{ quality: { id: 3, name: 'WEBDL-1080p' } }, { quality: { id: 15, name: 'WEBRip-1080p' } }] };
const web2160 = { name: 'WEB 2160p', allowed: true, items: [{ quality: { id: 18, name: 'WEBDL-2160p' } }] };
const bd = { quality: { id: 7, name: 'Bluray-1080p' }, allowed: true };
const formatItems = [{ format: 1, score: 1750 }, { format: 2, score: 1000 }, { format: 3, score: -10000 }, { format: 4, score: 0 }, { format: 5, score: 1700 }, { format: 6, score: 500 }];
// the anime profile: 1080p and 2160p share one position, scores decide between them
const ANIME = { id: 10, name: 'Best available (anime)', items: [{ quality: { id: 1, name: 'WEBDL-720p' }, allowed: false }, { name: '1080p / 2160p', allowed: true, items: [...web1080.items, { quality: bd.quality }, ...web2160.items] }], formatItems };
const FILMS = { id: 9, name: 'Best available (4K first)', items: [web1080, bd, web2160], formatItems };
const FORMATS = ['DD+', 'AAC', 'x265 (HD)', 'Dual audio', 'WEB Tier 01', 'HDR'].map((name, i) => ({ id: i + 1, name, specifications: [{ implementation: 'ReleaseTitleSpecification' }] }));

function arrFetch(next?: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (/sonarr|radarr/.test(u.host)) {
      if (u.pathname === '/api/v3/qualityprofile') return json(/radarr/.test(u.host) ? [FILMS] : [FILMS, ANIME]);
      if (u.pathname === '/api/v3/customformat') return json(FORMATS);
      if (u.pathname === '/api/v3/parse') {
        const t = u.searchParams.get('title')!;
        const quality = /720p/.test(t) ? { id: 1, name: 'WEBDL-720p' } : /2160p/.test(t) ? { id: 18, name: 'WEBDL-2160p' } : /BluRay/i.test(t) ? { id: 7, name: 'Bluray-1080p' } : /WEBRip/i.test(t) ? { id: 15, name: 'WEBRip-1080p' } : { id: 3, name: 'WEBDL-1080p' };
        const cf = [/DDP/.test(t) && 1, /AAC/.test(t) && 2, /x265/.test(t) && 3, /dual/i.test(t) && 4, /-NTb$/.test(t) && 5, /HDR/.test(t) && 6].filter(Boolean);
        return json({ parsedEpisodeInfo: { quality: { quality } }, customFormats: cf.map((id) => ({ id })) });
      }
    }
    return next ? next(input, init) : new Response('?', { status: 404 });
  }) as typeof fetch;
}
const mk = (env: Record<string, string> = {}, f = arrFetch()) => new ReleaseRanker(rankConfigFromEnv(env as never), { fetchImpl: f, arrs: () => ({ radarr: RADARR, sonarr: SONARR }) });
const GB = 1e9;
const J = { title: 'Frieren.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-SubsPlease', size: 1.4 * GB };
const D = { title: 'Frieren.S01E01.1080p.CR.WEB-DL.DUAL.AAC2.0.H.264-VARYG', size: 1.5 * GB };
const order = async (list: { title: string; size?: number }[], o: Parameters<ReleaseRanker['preferBoth']>[2] = {}, kind: 'sonarr' | 'radarr' = 'sonarr') => (await mk().preferBoth(kind, list, o)).list.map((x) => list.indexOf(x));

describe('which names say Japanese + English', () => {
  it('Dual audio, JPN+ENG, both languages named', () => {
    for (const t of [D.title, '[Judas] Frieren - 01 [1080p][Dual-Audio]', '[X] Frieren S01E01 (BD 1080p) [Dual Audio]', 'Suzume.2022.1080p.BluRay.JPN.ENG.x264-G', 'Frieren.S01E01.1080p.WEB-DL.JA+EN.AAC-G', 'Frieren.S01E01.1080p.WEB-DL.EN+JA.AAC-G']) expect(hasBothAudio(t), t).toBe(true);
  });
  it('not: one language, English dub only, subtitles, MULTi, or a dual with another language', () => {
    for (const t of [J.title, 'Frieren.S01E01.ENGLISH.DUBBED.1080p.WEB-DL-G', 'Frieren.S01E01.1080p.WEB-DL.JPN.ENG-SUB-G', 'Frieren.S01E01.1080p.MULTi.WEB-DL-G', 'Suzume.2022.DUAL.PT-BR.1080p.WEB-DL-G', 'Suzume.2022.German.DL.1080p.BluRay-G', 'Suzume.2022.DUAL.Dublado.1080p.WEB-DL-G', 'Dual.2022.1080p.WEB-DL-G']) expect(hasBothAudio(t), t).toBe(false);
  });
});

describe('which names are a dub without Japanese', () => {
  it('dub words or only other languages; never subtitles, dual, multi or an untagged name', () => {
    for (const t of ['[Yameii] Frieren - S01E01 [English Dub] [CR WEB-DL 1080p]', 'Solo.Leveling.S01E01.DUBBED.1080p.WEB.H264-SKYANiME', 'Jujutsu.Kaisen.S01E01.1080p.DSNP.WEB-DL.AAC2.0.x264-AndreMor.DUB', 'Suzume.2022.FRENCH.1080p.BluRay-G']) expect(dubOnly(t), t).toBe(true);
    for (const t of [J.title, D.title, 'Frieren.S01E01.1080p.WEB-DL.JPN.ENG-SUB-G', 'JUJUTSU KAISEN S01E01 VOSTFR 1080p WEB H.264 AAC -Tsundere-Raws [CR]', '[Dubs-Empire] Suzume (2023) [Multi Dubs][1080p]', 'Suzume.2022.GERMAN.DL.1080p.BluRay-G']) expect(dubOnly(t), t).toBe(false);
  });
});

describe('real lists from the indexers and Sonarr (22 Dec 2026)', () => {
  const P = toRankProfile({ id: 1, items: [{ quality: { id: 3 }, allowed: true }, { quality: { id: 0 }, allowed: true }] }, []);
  const first = (rows: [number, number, string][], n = 1) => {
    // the arr's score of each row as one format of that score
    const r: RankRow<{ title: string }>[] = rows.map(([s, gb, title], idx) => { P.formats.set(1000 + s, { score: s, name: 'x', itemDependent: false }); return { item: { title }, idx, qualityId: 3, qualityName: /2160p/.test(title) ? 'WEBDL-2160p' : 'WEBDL-1080p', formatIds: [1000 + s], size: gb * GB }; });
    return preferBothAudio(r, P).rows.slice(0, n).map((x) => x.idx);
  };
  it('Frieren: the best copy already has both', () => {
    expect(first([[3455, 1.91, 'Frieren.Beyond.Journeys.End.S01E01.REPACK.1080p.CR.WEB-DL.DUAL.DDP2.0.H.264-Kitsune'], [2650, 2, 'Soso.no.Furiren.S01E01.The.Journeys.End.1080p.CR.WEB-DL.AAC2.0.H.264-playWEB']])).toEqual([0]);
  });
  it('Solo Leveling: DD+ Japanese before AAC with both; once those are gone, both before the NF AAC copy only when not a smaller file', () => {
    expect(first([[1825, 1.69, 'Solo.Leveling.S01E01.2024.1080p.AMZN.WEB-DL.H.264.DDP2.0-ADWeb'], [1075, 1.12, 'Solo.Leveling.S01E01.2024.1080p.NF.WEB-DL.x264.AAC-ADWeb'], [1000, 1.73, 'Solo.Leveling.S01E01.1080p.CR.WEB-DL.Dual-Audio.AAC2.0.H.264-Arg0'], [0, 1.45, 'Solo.Leveling.S01E01.DUBBED.1080p.WEB.H264-SKYANiME']], 4)).toEqual([0, 2, 1, 3]);
  });
  it('Jujutsu Kaisen: a "2160p" upscale with both does not replace 1080p, and the dub-only copy is no longer second', () => {
    expect(first([[1150, 1.18, 'Jujutsu.Kaisen.S01E01.1080p.DSNP.WEB-DL.AAC2.0.x264-AndreMor'], [1150, 1.05, 'Jujutsu.Kaisen.S01E01.1080p.DSNP.WEB-DL.AAC2.0.x264-AndreMor.DUB'], [1150, 1.4, 'Jujutsu.Kaisen.S01E01.2020.1080p.DSNP.WEB-DL.AAC2.0.H.264-HHWEB'], [1000, 1.43, 'Jujutsu.Kaisen.S01E01.Ryomen.Sukuna.2160p.B-Global.WEB-DL.AAC2.0.H.264.DUAL-OLYMPUS']], 4)).toEqual([0, 2, 3, 1]);
  });
  it('a service label (75-150 points) is not quality', () => {
    expect(first([[1150, 1.4, 'Show.S01E01.1080p.DSNP.WEB-DL.AAC2.0.H.264-HHWEB'], [1000, 1.52, 'Show.S01E01.1080p.CR.WEB-DL.AAC2.0.x264.DUAL-sh4down']])).toEqual([1]);
  });
});

describe('theatrical first (Edison, 26 Dec 2026): another version of a film only when it is clearly the better copy', () => {
  const P = toRankProfile({ id: 1, items: [{ quality: { id: 3 }, allowed: true }, { quality: { id: 0 }, allowed: true }] }, []);
  const order = (rows: [number, number, string][]) => {
    const r: RankRow<{ title: string }>[] = rows.map(([s, gb, title], idx) => { P.formats.set(1000 + s, { score: s, name: 'x', itemDependent: false }); return { item: { title }, idx, qualityId: 3, qualityName: /2160p/.test(title) ? 'WEBDL-2160p' : 'WEBDL-1080p', formatIds: [1000 + s], size: gb * GB }; });
    return preferTheatrical(r, P).map((x) => x.idx);
  };
  it('an equal copy: the theatrical one goes first, the other version stays in the list', () => {
    expect(order([[1750, 9, 'Film.2001.EXTENDED.1080p.WEB-DL-A'], [1750, 8.5, 'Film.2001.1080p.WEB-DL-B']])).toEqual([1, 0]);
  });
  it('a clearly better copy of another version keeps its place', () => {
    expect(order([[1750, 20, 'Film.2001.EXTENDED.2160p.WEB-DL-A'], [1750, 8, 'Film.2001.1080p.WEB-DL-B']])).toEqual([0, 1]);
  });
  it('nothing to choose: the order is untouched', () => {
    expect(order([[1750, 9, 'Film.2001.1080p.WEB-DL-A'], [1000, 9, 'Film.2001.1080p.WEB-DL-B']])).toEqual([0, 1]);
    expect(order([[1750, 9, 'Film.2001.EXTENDED.1080p.WEB-DL-A'], [1000, 9, 'Film.2001.EXTENDED.1080p.WEB-DL-B']])).toEqual([0, 1]);
  });
});

describe('what counts as Japanese anime', () => {
  it('Sonarr, Radarr and Seerr shapes; never western or Chinese shows filed under anime, nor live action', () => {
    expect(isJapaneseAnime({ seriesType: 'anime', originalLanguage: { name: 'Japanese' } })).toBe(true);
    expect(isJapaneseAnime({ seriesType: 'anime' })).toBe(true);
    expect(isJapaneseAnime({ genres: ['Animation', 'Fantasy'], originalLanguage: { name: 'Japanese' } })).toBe(true);
    expect(isJapaneseAnime({ genres: [{ id: 16, name: 'Animation' }], originalLanguage: 'ja' })).toBe(true);
    expect(isJapaneseAnime({ seriesType: 'anime', originalLanguage: { name: 'English' } })).toBe(false);
    expect(isJapaneseAnime({ genres: ['Anime'], originalLanguage: { name: 'Chinese' } })).toBe(false);
    expect(isJapaneseAnime({ genres: ['Drama'], originalLanguage: { name: 'Japanese' } })).toBe(false);
    expect(isJapaneseAnime({ genres: ['Animation'], originalLanguage: { name: 'English' } })).toBe(false);
    expect(isJapaneseAnime({})).toBe(false);
  });
});

describe('both languages first, only at equal quality', () => {
  it('equal: both first', async () => { expect(await order([J, D])).toEqual([1, 0]); });
  it('better: both first; already first or nothing with both: no change', async () => {
    expect(await order([J, { ...D, title: D.title.replace('AAC2.0', 'DDP5.1') }])).toEqual([1, 0]);
    expect(await order([D, J])).toEqual([0, 1]);
    expect(await order([J, { ...J, title: J.title.replace('SubsPlease', 'Erai') }])).toEqual([0, 1]);
  });
  it('worse in any way: the Japanese copy stays first', async () => {
    const worse: [string, { title: string; size: number }, { title: string; size: number }][] = [
      ['sound', { ...J, title: J.title.replace('AAC2.0', 'DDP5.1') }, D],
      ['resolution', { ...J, title: 'Frieren.S01E01.2160p.WEB-DL.AAC2.0-G' }, D],
      ['720p', J, { ...D, title: D.title.replace('1080p', '720p') }],
      ['re-encode', J, { ...D, title: D.title.replace('H.264', 'x265') }],
      ['web against disc', { ...J, title: 'Frieren.S01E01.1080p.BluRay.AAC-G' }, D],
      ['webrip against web-dl', J, { ...D, title: D.title.replace('WEB-DL', 'WEBRip') }],
      ['group tier', { ...J, title: 'Frieren.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-NTb' }, D],
      ['smaller file', J, { ...D, size: 0.6 * GB }],
    ];
    for (const [why, a, b] of worse) expect(await order([a, b]), why).toEqual([0, 1]);
  });
  it('a better Japanese copy leads, and both languages come right after it, before the copies they equal', async () => {
    const best = { ...J, title: J.title.replace('AAC2.0', 'DDP5.1') };
    expect(await order([best, J, D])).toEqual([0, 2, 1]);
  });
  it('films: 1080p with both never beats 4K; at 4K with the same sound it wins', async () => {
    const k = { title: 'Suzume.2022.2160p.WEB-DL.DDP5.1.HDR-G', size: 15 * GB };
    expect(await order([k, { title: 'Suzume.2022.1080p.BluRay.DUAL.DDP5.1-G', size: 15 * GB }], {}, 'radarr')).toEqual([0, 1]);
    expect(await order([k, { title: 'Suzume.2022.2160p.WEB-DL.JPN.ENG.DDP5.1.HDR-G', size: 16 * GB }], {}, 'radarr')).toEqual([1, 0]);
  });
  it('a picked language still wins; both languages are preferred inside its group', async () => {
    const fr = { title: 'Frieren.S01E01.FRENCH.1080p.WEB-DL.AAC2.0-G', size: 1.5 * GB };
    const en = { title: 'Frieren.S01E01.ENGLISH.1080p.WEB-DL.AAC2.0-G', size: 1.5 * GB };
    expect(await order([fr, J, D], { lang: { want: 'fr', original: 'Japanese' } })).toEqual([0, 2, 1]);
    expect(await order([en, D, J], { lang: { want: 'en', original: 'Japanese' } })).toEqual([1, 0, 2]);
    expect(await order([J, D], { lang: { want: 'ja', original: 'Japanese' } })).toEqual([1, 0]);
  });
  it('a season pack never overtakes the episode', async () => {
    expect(await order([J, { title: 'Frieren.S01.1080p.CR.WEB-DL.DUAL.AAC2.0.H.264-VARYG', size: 40 * GB }])).toEqual([0, 1]);
  });
  it('unknown quality never wins; arr down or switched off = no change', async () => {
    const down = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect((await mk({}, down).preferBoth('sonarr', [J, D])).list).toEqual([J, D]);
    expect((await mk({ ANIME_BOTH_AUDIO: 'off' }).preferBoth('sonarr', [J, D])).list).toEqual([J, D]);
    expect((await mk({ RELEASE_RANK: 'off' }).preferBoth('sonarr', [J, D])).list).toEqual([J, D]);
  });
});

describe('the copy that is really grabbed', () => {
  let w: World;
  beforeEach(async () => { w = new World(); await w.start(); });
  afterEach(async () => { await w.stop(); });
  const REQ: PrefilterRequest = { kind: 'sonarr', app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Frieren S01E01', season: 1, episode: 1, ids: { tvdbId: 9, title: 'Frieren', anime: true }, bothAudio: true };
  const run = async (req: PrefilterRequest = REQ) => {
    const config = prefilterConfigFromEnv({} as never);
    const pf = new ReleasePrefilter(config, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(config), triage: w.triage().triage, ranker: mk({}, arrFetch(w.fetchImpl)) });
    return (await pf.searchAndGrab(req)).picked?.title;
  };
  it('both languages when equal, even when its check answers later than the Japanese one', async () => {
    w.add(103, J);
    w.add(103, { ...D, nzbDelayMs: 700 });
    expect(await run()).toBe(D.title);
  });
  it('the copy with both was taken down: the Japanese one', async () => {
    w.add(103, J);
    w.add(103, { ...D, allDead: true });
    expect(await run()).toBe(J.title);
  });
  it('the best Japanese copy was taken down: both languages before an equal Japanese one', async () => {
    w.add(103, { ...J, title: J.title.replace('AAC2.0', 'DDP5.1'), allDead: true });
    w.add(103, J);
    w.add(103, D);
    expect(await run()).toBe(D.title);
  });
  it('never a dub-only copy while a Japanese one is alive', async () => {
    w.add(103, { ...J, allDead: true });
    w.add(103, { ...J, title: 'Frieren.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-AndreMor.DUB' });
    w.add(103, { ...J, title: J.title.replace('SubsPlease', 'Erai') });
    expect(await run()).toContain('Erai');
  });
  it('not anime: the order is untouched', async () => {
    w.add(103, J);
    w.add(103, D);
    expect(await run({ ...REQ, bothAudio: false })).toBe(J.title);
  });
  it('looked up before Play: same choice, by the anime profile', async () => {
    w.addIndexer(1, 'NZBgeek');
    w.add(103, J);
    w.add(103, D);
    const t = w.triage();
    const hedge = new HedgedSearch({ ...hedgeConfigFromEnv({}), deadlineMs: 600, afterMs: 100, topWaitMs: 50 }, { prowlarr: PROWLARR, fetchImpl: w.fetchImpl, budget: t.budget });
    const ra = new ResolveAhead(resolveConfigFromEnv({}), { hedge, triage: t.triage, ranker: mk({}, arrFetch(w.fetchImpl)) });
    const q: ResolveRequest = { key: 'tv:5:1:1', profile: 'edison', reason: 'title-open', label: 'Frieren S01E01', query: { kind: 'tv', tvdbId: 9, season: 1, episode: 1 }, anime: true, bothAudio: true };
    expect((await ra.resolve(q)).pick?.title).toBe(D.title);
  });
});

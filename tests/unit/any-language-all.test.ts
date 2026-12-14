import { describe, expect, it, vi } from 'vitest';
import { ALL_CODES, LANG_REGIONS, to2, to3 } from '../../shared/lang-catalog';
import { lang2, lang3 } from '../../shared/lang-codes';
import { langName } from '../../shared/lang-names';
import { plannedTranslations, translationTargets } from '../../shared/subs/translated';
import { releaseLanguages, rankCandidates } from '../../server/src/pipeline/companions';
import { audioLanguages } from '../../server/src/pipeline/release-rank';
import { SubtitleRequests } from '../../server/src/pipeline/subrequests';
import { pickerLists, subtitleRequestNote } from '../../web/src/components/titleMenuLogic';
import type { Track } from '../../shared/types';

describe('every language in the world (Edison, 14 Dec)', () => {
  it('knows all 184 ISO 639-1 languages, each in exactly one region', () => {
    expect(ALL_CODES).toHaveLength(184);
    const inRegions = LANG_REGIONS.flatMap((r) => r.codes);
    expect(new Set(inRegions).size).toBe(inRegions.length);
    expect([...inRegions].sort()).toEqual([...ALL_CODES].sort());
  });
  it('maps 2-letter codes to the 3-letter codes files carry, and back (bibliographic, as before)', () => {
    expect(['en', 'fr', 'de', 'zh', 'ja', 'es', 'pt'].map(lang3)).toEqual(['eng', 'fre', 'ger', 'chi', 'jpn', 'spa', 'por']);
    expect(['hi', 'ta', 'ar', 'nl', 'cs', 'el', 'fa', 'ro'].map(lang3)).toEqual(['hin', 'tam', 'ara', 'dut', 'cze', 'gre', 'per', 'rum']);
    expect(['nld', 'ces', 'ell', 'fra', 'deu', 'zho'].map(lang3)).toEqual(['dut', 'cze', 'gre', 'fre', 'ger', 'chi']);
    expect(['hin', 'dut', 'nld', 'tha', 'chi'].map(lang2)).toEqual(['hi', 'nl', 'nl', 'th', 'zh']);
    expect(lang3('zh-yue')).toBe('chi');
    expect(lang3('')).toBe('und');
    expect(lang3('xyz')).toBe('xyz');
    expect(to3('qq')).toBeUndefined();
    expect(to2('und')).toBeUndefined();
  });
  it('names every language, even where the platform has no name', () => {
    for (const c of ALL_CODES) expect(langName(c)).not.toBe(c.toUpperCase());
    expect(langName('hi')).toBe('Hindi');
  });
  it('reads any language a release name says', () => {
    expect(releaseLanguages('Spider-Man.Into.the.Spider-Verse.2018.1080p.BluRay.Hindi.DD5.1.x264-GRP').langs).toContain('hi');
    expect(audioLanguages('RRR.2022.1080p.WEB-DL.Tam.Tel.Hin.Mal.Kan.DDP5.1-GRP').named).toEqual(new Set(['ta', 'te', 'hi', 'ml', 'kn']));
    expect(releaseLanguages('Parasite.2019.1080p.BluRay.Vietnamese.AAC-GRP').langs).toContain('vi');
    expect(releaseLanguages('Amelie.2001.1080p.BluRay.Polish.Lektor.x264').langs).toContain('pl');
    // a title word before the year is not a language
    expect(audioLanguages('The.Polish.Detective.2020.1080p.WEB-DL').named.has('pl')).toBe(false);
    // "Latin" is Latin-American Spanish in names, never the Latin language
    expect(audioLanguages('Coco.2017.1080p.Spanish.Latin.DD5.1').named.has('la')).toBe(false);
    const ranked = rankCandidates(
      [
        { title: 'Spider-Man.Into.the.Spider-Verse.2018.1080p.BluRay.x264', size: 9e9, downloadUrl: 'a' },
        { title: 'Spider-Man.Into.the.Spider-Verse.2018.720p.BluRay.Hindi.English.x264', size: 2e9, downloadUrl: 'b' },
      ],
      'hi',
      2018,
    );
    expect(ranked.map((c) => c.downloadUrl)).toEqual(['b']);
  });
  it('adds a translated track in ANY language you picked (and only the app languages otherwise)', () => {
    expect(translationTargets('vi')).toContain('vi');
    expect(translationTargets()).not.toContain('vi');
    expect(translationTargets('es-419')).toContain('es-419');
    const subs: Track[] = [{ index: 3, label: 'English', language: 'eng', format: 'vtt', url: '/s/3.vtt' }];
    const plan = plannedTranslations(subs, { yours: 'sw' })!;
    expect(plan.tracks.find((t) => t.language === 'sw')?.label).toBe('Swahili · Translated');
  });
});

describe('"More languages" picker (found first, then regions)', () => {
  it('puts what copies of the title carry first, then the original and yours, never what the file has', () => {
    const L = pickerLists({ have: ['eng', 'spa'], found: ['es', 'hi', 'fr'], original: 'ja', yours: 'en', region: 'sa', query: '' });
    expect(L.top.map((o) => o.v)).toEqual(['hi', 'fr', 'ja']);
    expect(L.list.map((o) => o.v)).toContain('ta');
    expect(L.list.map((o) => o.label)).toEqual([...L.list.map((o) => o.label)].sort((a, b) => a.localeCompare(b)));
  });
  it('typing finds a language anywhere in the world, names that start with it first', () => {
    const L = pickerLists({ have: [], region: 'ew', query: 'tam' });
    expect(L.list[0]!.v).toBe('ta');
    expect(pickerLists({ have: [], region: 'ew', query: 'zzzz' }).list).toEqual([]);
    expect(pickerLists({ have: ['vie'], region: 'ew', query: 'viet' }).list).toEqual([]);
  });
  it('finds a language by any name people use for it, whatever the platform calls it (live: Chrome names tl "Filipino")', () => {
    for (const [q, code] of [['tag', 'tl'], ['filip', 'tl'], ['farsi', 'fa'], ['bengali', 'bn'], ['bangla', 'bn'], ['mandarin', 'zh'], ['cantonese', 'zh'], ['frisian', 'fy'], ['bokmal', 'nb'], ['volapuk', 'vo']] as const)
      expect(pickerLists({ have: [], region: 'ew', query: q }).list.map((x) => x.v), q).toContain(code);
  });
  it('says plainly where a subtitle request stands (no time estimates)', () => {
    expect(subtitleRequestNote('ar', { status: 'working' })).toMatch(/^Looking for Arabic subtitles/);
    expect(subtitleRequestNote('ar', { status: 'ready' })).toBe('Arabic subtitles are ready. Play uses them.');
    expect(subtitleRequestNote('ar', { status: 'failed' })).toMatch(/translated track/);
    for (const st of ['working', 'ready', 'failed']) expect(subtitleRequestNote('de', { status: st })).not.toMatch(/NAS|download|minute|second/i);
  });
});

describe('subtitle requests through Bazarr', () => {
  const cfg = { bazarr: { url: 'http://bz', apiKey: 'k' }, radarr: { url: 'http://rd', apiKey: 'r' } };
  it('finds the Radarr id, asks Bazarr for the language, then asks Jellyfin to re-read the item', async () => {
    const calls: string[] = [];
    let patched = false;
    const fetchImpl = vi.fn(async (u: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.startsWith('http://rd/api/v3/movie')) return new Response(JSON.stringify([{ id: 42 }]));
      if (u.startsWith('http://bz/api/movies?')) return new Response(JSON.stringify({ data: [{ subtitles: [{ code2: 'en', path: '/m/a.en.srt' }, ...(patched ? [{ code2: 'hi', path: '/m/a.hi.srt' }] : [])] }] }));
      if (init?.method === 'PATCH') patched = true;
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const refresh = vi.fn(async () => undefined);
    const sr = new SubtitleRequests(cfg, { fetchImpl, refresh, sleep: async () => undefined });
    expect(sr.request({ itemId: 'jf1', kind: 'movie', tmdbId: '324857' }, 'hi')).toEqual({ status: 'working' });
    await vi.waitFor(() => expect(sr.status('jf1', 'hi').status).toBe('ready'));
    expect(calls).toContain('PATCH http://bz/api/movies/subtitles?radarrid=42&language=hi&forced=False&hi=False');
    expect(refresh).toHaveBeenCalledWith('jf1');
    // the same language again the same day: no second search
    sr.request({ itemId: 'jf1', kind: 'movie', tmdbId: '324857' }, 'hi');
    expect(calls.filter((c) => c.startsWith('PATCH'))).toHaveLength(1);
  });
  it("downloads the best offer itself when Bazarr's automatic pick skips a low-score language (live: Bengali 56 < 70)", async () => {
    const calls: string[] = [];
    let got = false;
    const fetchImpl = vi.fn(async (u: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.startsWith('http://rd/')) return new Response(JSON.stringify([{ id: 160 }]));
      if (u.includes('/api/providers/movies') && (init?.method ?? 'GET') === 'GET')
        return new Response(JSON.stringify({ data: [
          { language: 'bn', forced: 'False', hearing_impaired: 'False', provider: 'subf2m', subtitle: 'low', score: 40, original_format: 'False' },
          { language: 'bn', forced: 'False', hearing_impaired: 'False', provider: 'subf2m', subtitle: 'best', score: 56, original_format: 'False' },
          { language: 'bn', forced: 'True', hearing_impaired: 'False', provider: 'x', subtitle: 'forced', score: 90 },
          { language: 'fr', forced: 'False', hearing_impaired: 'False', provider: 'x', subtitle: 'fr', score: 90 },
        ] }));
      if (u.includes('/api/providers/movies') && init?.method === 'POST') { got = u.includes('subtitle=best'); return new Response(null, { status: 204 }); }
      if (u.startsWith('http://bz/api/movies?')) return new Response(JSON.stringify({ data: [{ subtitles: got ? [{ code2: 'bn', path: '/m/a.bn.srt' }] : [] }] }));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const sr = new SubtitleRequests(cfg, { fetchImpl, sleep: async () => undefined });
    sr.request({ itemId: 'jf3', kind: 'movie', tmdbId: '324857' }, 'bn');
    await vi.waitFor(() => expect(sr.status('jf3', 'bn').status).toBe('ready'));
    const posts = calls.filter((c) => c.startsWith('POST'));
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('radarrid=160&hi=False&forced=False&original_format=False&provider=subf2m&subtitle=best');
  });
  it('says so when no subtitle site has it, and lists what the sites do hold', async () => {
    const fetchImpl = vi.fn(async (u: string) => {
      if (u.startsWith('http://rd/')) return new Response(JSON.stringify([{ id: 7 }]));
      if (u.includes('/api/providers/movies')) return new Response(JSON.stringify({ data: [{ language: 'en' }, { language: 'pt:forced' }, { language: 'ar' }, { language: 'en' }] }));
      if (u.startsWith('http://bz/api/movies?')) return new Response(JSON.stringify({ data: [{ subtitles: [{ code2: 'en', path: '/m/a.en.srt' }, { code2: 'sw', path: null }] }] }));
      if (u.includes('/api/movies/subtitles')) return new Response(null, { status: 204 });
      return new Response('nope', { status: 500 });
    }) as unknown as typeof fetch;
    const sr = new SubtitleRequests(cfg, { fetchImpl, sleep: async () => undefined });
    sr.request({ itemId: 'jf2', kind: 'movie', tmdbId: '1' }, 'sw');
    await vi.waitFor(() => expect(sr.status('jf2', 'sw')).toEqual({ status: 'failed', why: 'no subtitle site has it' }));
    expect(await sr.languagesFound({ itemId: 'jf2', kind: 'movie', tmdbId: '1' })).toEqual(['en', 'pt', 'ar']);
  });
  it('is off without Bazarr', () => {
    const sr = new SubtitleRequests({}, { fetchImpl: fetch });
    expect(sr.enabled).toBe(false);
    expect(sr.request({ itemId: 'x', kind: 'movie' }, 'fr').status).toBe('failed');
  });
});

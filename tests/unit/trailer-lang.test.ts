import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { pickTrailer, type TrailerVideo } from '../../server/src/catalog/map';
import { langRank, resolveWant, spokenLang, trailerWant } from '../../shared/trailer-lang';

// Real TMDB video lists read 14 Dec 2026 (en,null list + the original language and Spanish), local\lang\tl5.sh
type Entry = { title: string; original: string; en: TrailerVideo[]; more: TrailerVideo[] };
const lists = JSON.parse(readFileSync(new URL('../fixtures/tmdb-trailer-videos-2026-12-14.json', import.meta.url), 'utf8')) as Record<string, Entry>;
const pick = (id: string, want?: string) => {
  const e = lists[id]!;
  const all = [...e.more, ...e.en];
  const r = want ? pickTrailer(all, e.title, { want: want === 'orig' ? e.original : want, original: e.original }) : pickTrailer(e.en, e.title);
  return all.find((v) => v.key === r?.key);
};

describe('the language a trailer is heard in', () => {
  it('reads dubs and subtitled uploads from the name, not the market tag', () => {
    expect(spokenLang({ iso_639_1: 'en', name: 'Official Trailer [Subtitled]' }, 'ja')).toBe('ja');
    expect(spokenLang({ iso_639_1: 'en', name: 'Official English Dub Trailer' }, 'ja')).toBe('en');
    expect(spokenLang({ iso_639_1: 'en', name: 'Trailer (Dubbed)' }, 'ja')).toBe('en');
    expect(spokenLang({ iso_639_1: 'ja', name: 'スペシャル予告（字幕版）' }, 'en')).toBe('en');
    expect(spokenLang({ iso_639_1: 'ko', name: '[너의 이름은.] 더빙판 티저 예고편' }, 'ja')).toBe('ko');
    expect(spokenLang({ iso_639_1: 'es', name: 'Tráiler oficial VOS en Español' }, 'ko')).toBe('ko');
    expect(spokenLang({ iso_639_1: 'ja', name: '本PV' }, 'ja')).toBe('ja');
    expect(spokenLang({ iso_639_1: null, name: 'Trailer' }, 'ja')).toBeUndefined();
  });
  it('ranks the wanted language made for it first, subtitled uploads after, then the original', () => {
    expect(langRank({ iso_639_1: 'ja', name: '本PV' }, 'ja', 'ja')).toBe(0);
    expect(langRank({ iso_639_1: 'en', name: 'Official Trailer [Subtitled]' }, 'ja', 'ja')).toBe(1);
    expect(langRank({ iso_639_1: 'ja', name: '本PV' }, 'es', 'ja')).toBe(2);
    expect(langRank({ iso_639_1: 'en', name: 'Official Trailer [Subtitled]' }, 'es', 'ja')).toBe(3);
    expect(langRank({ iso_639_1: 'ko', name: 'teaser' }, 'es', 'ja')).toBe(5);
  });
});

describe('which language a profile wants', () => {
  it('follows the playback rule: this title, then original, then your language', () => {
    expect(trailerWant({}, ['tmdb-tv-1'])).toBe('orig');
    expect(trailerWant({ originalLanguage: false, defaultAudioLang: 'es' }, ['tmdb-tv-1'])).toBe('es');
    expect(trailerWant({ originalLanguage: false }, ['tmdb-tv-1'])).toBe('en');
    expect(trailerWant({ titlePrefs: { 'tmdb-tv-1': { audioLang: 'en' } } }, ['tmdb-tv-1'])).toBe('en');
    expect(trailerWant({ originalLanguage: false, defaultAudioLang: 'es', titlePrefs: { x: { audioLang: 'orig' } } }, [undefined, 'x'])).toBe('orig');
    expect(trailerWant(null, [])).toBe('orig');
    expect(resolveWant('orig', 'ja')).toBe('ja');
    expect(resolveWant('orig', 'cn')).toBe('zh');
    expect(resolveWant('orig', undefined)).toBeUndefined();
    expect(resolveWant('es', 'ja')).toBe('es');
  });
});

describe('pickTrailer with a wanted language (real TMDB lists)', () => {
  it('anime in the original language: a Japanese PV, never the English dub or a [Subtitled] upload', () => {
    for (const id of ['tv:209867', 'tv:95479', 'tv:85937', 'tv:127532', 'movie:372058', 'movie:129']) {
      const v = pick(id, 'orig')!;
      expect(v.iso_639_1, lists[id]!.title).toBe('ja');
      expect(v.name, lists[id]!.title).not.toMatch(/dub|subtitl/i);
    }
  });
  it('without a language the plain pick is unchanged (the English-market main trailer)', () => {
    expect(pick('movie:693134')?.name).toBe('Official Trailer');
    expect(pick('tv:209867')?.iso_639_1).toBe('en');
  });
  it('Korean, French and Spanish originals get their own trailers', () => {
    expect(pick('tv:93405', 'orig')?.iso_639_1).toBe('ko');
    expect(pick('movie:496243', 'orig')?.iso_639_1).toBe('ko');
    expect(pick('movie:915935', 'orig')?.iso_639_1).toBe('fr');
    expect(pick('tv:71446', 'orig')?.iso_639_1).toBe('es');
  });
  it('your language: a dub or native upload in it; else the original, never an upload subtitled for another market', () => {
    expect(pick('movie:372058', 'en')?.name).toMatch(/dub/i);
    expect(pick('movie:693134', 'es')?.iso_639_1).toBe('es');
    expect(pick('movie:129', 'es')?.iso_639_1).toBe('es');
    // Frieren has no English dub trailer: its English-market uploads are Japanese audio with burned English text
    const f = pick('tv:209867', 'en')!;
    expect(f.iso_639_1).toBe('ja');
  });
  it('an English film in its original language keeps the main trailer', () => {
    expect(pick('movie:693134', 'orig')?.name).toBe('Official Trailer');
    expect(pick('movie:1011985', 'orig')?.name).toBe(pick('movie:1011985')?.name);
  });
  it('a known sub-720p upload never wins on language alone', () => {
    const vids: TrailerVideo[] = [
      { key: 'aaaaaaaa1', name: 'PV', type: 'Trailer', site: 'YouTube', size: 480, iso_639_1: 'ja' },
      { key: 'bbbbbbbb2', name: 'Official Trailer', type: 'Trailer', site: 'YouTube', size: 1080, iso_639_1: 'en' },
      { key: 'cccccccc3', name: 'PV2', type: 'Teaser', site: 'YouTube', size: 1080, iso_639_1: 'ja' },
    ];
    expect(pickTrailer(vids, 'x', { want: 'ja', original: 'ja' })?.key).toBe('cccccccc3');
    expect(pickTrailer(vids.slice(0, 2), 'x', { want: 'ja', original: 'ja' })?.key).toBe('bbbbbbbb2');
  });
});

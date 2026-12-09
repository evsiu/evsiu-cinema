import { describe, expect, it } from 'vitest';
import { animeAudioHint, animeFromLibrary, baseLangs, categoryOf, effectivePrefs, pickSubtitleTrack, subtitleLangFor, withTitlePref } from '../../shared/title-prefs';
import { DEFAULT_SETTINGS } from '../../shared/types';

const S = { ...DEFAULT_SETTINGS };
describe('title category', () => {
  it('anime = animation made in Japan, or the anime keyword', () => {
    expect(categoryOf({ genres: ['Animation', 'Action'], facts: { originalLanguage: 'ja', countries: ['JP'], keywords: [] } })).toBe('anime');
    expect(categoryOf({ genres: ['Drama'], facts: { keywords: ['Anime'] } })).toBe('anime');
  });
  it('a live-action Japanese film is foreign, not anime', () => {
    expect(categoryOf({ genres: ['Drama'], facts: { originalLanguage: 'ja', countries: ['JP'], keywords: [] } })).toBe('foreign');
  });
  it('a Western cartoon and an English film have no category', () => {
    expect(categoryOf({ genres: ['Animation'], facts: { originalLanguage: 'en', countries: ['US'], keywords: [] } })).toBeUndefined();
    expect(categoryOf({ genres: ['Drama'] })).toBeUndefined();
  });
});
describe('title category: TMDB names', () => {
  it('reads language / country names as the facts carry them', () => {
    expect(categoryOf({ genres: ['Animation'], facts: { originalLanguage: 'Japanese', countries: ['Japan'], keywords: [] } })).toBe('anime');
    expect(categoryOf({ genres: ['Drama'], facts: { originalLanguage: 'English', countries: ['United States of America'], keywords: [] } })).toBeUndefined();
    expect(categoryOf({ genres: ['Drama'], facts: { originalLanguage: 'Korean', countries: ['South Korea'], keywords: [] } })).toBe('foreign');
    expect(categoryOf({ genres: ['Drama'], facts: { originalLanguage: 'No Language', countries: [], keywords: [] } })).toBeUndefined();
  });
});
describe('language rules', () => {
  it('anime: Japanese audio + English subtitles by default', () => {
    expect(effectivePrefs(S, 'a', 'anime')).toMatchObject({ audioLang: 'ja', subtitleLang: 'en', source: 'anime' });
  });
  it('anime rule set to "default" falls back to the profile', () => {
    expect(effectivePrefs({ ...S, animeAudioLang: 'default', animeSubtitleLang: 'default' }, 'a', 'anime')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'profile' });
  });
  it('foreign: original audio, subtitles in the viewer’s language', () => {
    expect(effectivePrefs(S, 'f', 'foreign')).toMatchObject({ audioLang: 'orig', subtitleLang: 'en', source: 'foreign' });
    expect(effectivePrefs({ ...S, defaultAudioLang: 'es', defaultSubtitleLang: 'off' }, 'f', 'foreign').subtitleLang).toBe('es');
    expect(effectivePrefs({ ...S, defaultSubtitleLang: 'fr' }, 'f', 'foreign').subtitleLang).toBe('fr');
  });
  it('foreign rule off: the profile default', () => {
    expect(effectivePrefs({ ...S, foreignFilms: 'default' }, 'f', 'foreign')).toMatchObject({ audioLang: 'en', source: 'profile' });
  });
  it('a title’s own choice wins over the category; English audio on an anime drops its subtitles', () => {
    const s = { ...S, titlePrefs: { a: { audioLang: 'en' } } };
    expect(effectivePrefs(s, 'a', 'anime')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'title' });
    const s2 = { ...S, titlePrefs: { a: { audioLang: 'en', subtitleLang: 'es' } } };
    expect(effectivePrefs(s2, 'a', 'anime')).toMatchObject({ audioLang: 'en', subtitleLang: 'es' });
  });
  it('ordinary titles use the profile defaults', () => {
    expect(effectivePrefs(S, 'x')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'profile' });
    expect(baseLangs(S)).toMatchObject({ source: 'profile' });
  });
  it('an override equal to the profile default is still dropped for ordinary titles', () => {
    expect(withTitlePref(S, 'x', { audioLang: 'en' }).titlePrefs).toEqual({});
  });
});

describe('anime default (Japanese audio + English subtitles, a switch in Settings)', () => {
  const P = { defaultAudioLang: 'en', defaultSubtitleLang: 'off', animeAudioLang: 'ja', animeSubtitleLang: 'en' };
  it('is on by default and the switch turns it off', () => {
    expect(effectivePrefs(P, 'x1', 'anime')).toMatchObject({ audioLang: 'ja', subtitleLang: 'en', source: 'anime' });
    expect(effectivePrefs({ ...P, animeRule: false }, 'x1', 'anime')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'profile' });
  });
  it('recognises anime from library facts alone', () => {
    expect(animeFromLibrary({ genres: ['Anime'] })).toBe(true);
    expect(animeFromLibrary({ genres: ['Action'], tags: ['anime'] })).toBe(true);
    expect(animeFromLibrary({ genres: ['Animation'], countries: ['Japan'] })).toBe(true);
    expect(animeFromLibrary({ genres: ['Animation'], originalTitle: '葬送のフリーレン' })).toBe(true);
    expect(animeFromLibrary({ genres: ['Animation', 'Comedy'], audioLangs: ['jpn', 'eng'] })).toBe(true);
    expect(animeFromLibrary({ genres: ['Animation', 'Family'], countries: ['United States of America'], audioLangs: ['eng'], originalTitle: 'Frozen' })).toBe(false);
    expect(animeFromLibrary({ genres: ['Animation'], originalTitle: '哪吒之魔童降世', audioLangs: ['chi'] })).toBe(false);
    expect(animeFromLibrary({ genres: ['Drama'], countries: ['Japan'], audioLangs: ['jpn'] })).toBe(false);
  });
  it('asks the server to apply it only when this device does not already know and the title has no choice of its own', () => {
    expect(animeAudioHint(P, 'unknown-title')).toBe('ja');
    expect(animeAudioHint({ ...P, animeRule: false }, 'unknown-title')).toBeUndefined();
    expect(animeAudioHint({ ...P, titlePrefs: { t: { audioLang: 'en' } } }, 't')).toBeUndefined();
    expect(animeAudioHint({ ...P, animeAudioLang: 'default' }, 'unknown-title')).toBeUndefined();
  });
  it('drops the English subtitles when the file has no Japanese track (English audio plays)', () => {
    const eff = effectivePrefs(P, 'x2', 'anime');
    expect(subtitleLangFor(eff, P, 'jpn')).toBe('en');
    expect(subtitleLangFor(eff, P, 'eng')).toBe('off');
    expect(subtitleLangFor(eff, { ...P, defaultSubtitleLang: 'es' }, 'eng')).toBe('es');
    expect(subtitleLangFor(effectivePrefs(P, 'x3'), P, 'eng')).toBe('off');
  });
  it('starts on the full English track, not Signs & Songs', () => {
    const subs = [
      { index: 3, language: 'eng', label: 'English (Signs & Songs)' },
      { index: 4, language: 'eng', label: 'English' },
      { index: 5, language: 'spa', label: 'Spanish' },
    ];
    expect(pickSubtitleTrack(subs, 'en')).toBe(4);
    expect(pickSubtitleTrack(subs.slice(0, 1), 'en')).toBe(3);
    expect(pickSubtitleTrack(subs, 'de')).toBe(-1);
    expect(pickSubtitleTrack(subs, 'off')).toBe(-1);
  });
});

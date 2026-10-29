import { describe, expect, it } from 'vitest';
import { baseLangs, categoryOf, effectivePrefs, withTitlePref } from '../../shared/title-prefs';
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

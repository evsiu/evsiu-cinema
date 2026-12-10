import { describe, expect, it } from 'vitest';
import { baseLangs, dropSubtitlePicks, effectivePrefs, langCode, requestAudioLang, withTitlePref, yourLanguage } from '../../shared/title-prefs';
import { startSubtitleTrack, subtitleLangFor } from '../../shared/subtitle-pick';
import { DEFAULT_SETTINGS } from '../../shared/types';

// Edison, 9 Dec 2026: every title plays in its original language; subtitles in your language only when that audio isn't yours
const S = { ...DEFAULT_SETTINGS };
const OFF = { ...S, originalLanguage: false };

describe('original-language rule', () => {
  it('is on by default: original audio, subtitles decided by what is heard', () => {
    expect(S.originalLanguage).toBe(true);
    expect(effectivePrefs(S, 'a', 'ja')).toMatchObject({ audioLang: 'orig', subtitleLang: 'en', source: 'original', autoSubs: true });
    expect(effectivePrefs(S, 'b', 'en')).toMatchObject({ audioLang: 'orig', subtitleLang: 'off', source: 'original' });
    // original not known yet: subtitles offered in your language until the audio that plays settles it
    expect(effectivePrefs(S, 'c', undefined).subtitleLang).toBe('en');
  });
  it('subtitles follow the audio that actually plays', () => {
    const e = effectivePrefs(S, 'x', undefined);
    expect(subtitleLangFor(e, S, 'jpn')).toBe('en'); // anime in Japanese
    expect(subtitleLangFor(e, S, 'eng')).toBe('off'); // English film (Spider-Man): none
    expect(subtitleLangFor(e, S, 'und', 'ko')).toBe('en'); // unlabelled track: the original language decides
    expect(subtitleLangFor(e, S, 'eng', 'ja')).toBe('off'); // anime without its Japanese track: English plays, no subtitles
    expect(subtitleLangFor(e, { ...S, defaultAudioLang: 'es' }, 'eng')).toBe('es');
  });
  it('off: your language and the Subtitles setting, for every title', () => {
    expect(effectivePrefs(OFF, 'a', 'ja')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'profile' });
    expect(effectivePrefs({ ...OFF, defaultSubtitleLang: 'en' }, 'a', 'ja').subtitleLang).toBe('en');
    expect(effectivePrefs(OFF, 'a').autoSubs).toBeUndefined();
    expect(baseLangs(OFF)).toMatchObject({ source: 'profile' });
  });
  it('a title’s own choice wins; picking only its audio keeps subtitles automatic', () => {
    expect(effectivePrefs({ ...S, titlePrefs: { a: { audioLang: 'en' } } }, 'a', 'ja')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', source: 'title', autoSubs: true });
    expect(effectivePrefs({ ...S, titlePrefs: { a: { audioLang: 'ja' } } }, 'a', 'en')).toMatchObject({ audioLang: 'ja', subtitleLang: 'en' });
    expect(effectivePrefs({ ...S, titlePrefs: { a: { subtitleLang: 'es' } } }, 'a', 'en')).toMatchObject({ subtitleLang: 'es', source: 'title' });
    expect(effectivePrefs({ ...S, titlePrefs: { a: { subtitleLang: 'off' } } }, 'a', 'ja').autoSubs).toBeUndefined();
  });
  it('an override equal to what the rule gives is dropped', () => {
    expect(withTitlePref(S, 'x', { audioLang: 'orig' }).titlePrefs).toEqual({});
    expect(withTitlePref(OFF, 'x', { audioLang: 'en' }).titlePrefs).toEqual({});
  });
  it('your language; language codes from TMDB codes and names', () => {
    expect(yourLanguage(S)).toBe('en');
    expect(yourLanguage({ defaultAudioLang: 'orig', defaultSubtitleLang: 'fr' })).toBe('fr');
    expect(langCode('ja')).toBe('ja');
    expect(langCode('jpn')).toBe('ja');
    expect(langCode('Japanese')).toBe('ja');
    expect(langCode('xx')).toBeUndefined();
    expect(langCode('No Language')).toBeUndefined();
  });
  it('fetching asks for a language only for a title’s own choice or with the rule off', () => {
    expect(requestAudioLang(S, 't')).toBeUndefined();
    expect(requestAudioLang({ ...S, titlePrefs: { t: { audioLang: 'es' } } }, 't')).toBe('es');
    expect(requestAudioLang(OFF, 't')).toBe('en');
    expect(requestAudioLang({ ...S, titlePrefs: { t: { audioLang: 'orig' } } }, 't')).toBeUndefined();
  });
  it('subtitle picks saved before the rule are dropped once (Spider-Man kept English on)', () => {
    expect(dropSubtitlePicks({ a: { subtitleLang: 'en' }, b: { audioLang: 'ja', subtitleLang: 'en' }, c: { quality: '720p' } })).toEqual({ b: { audioLang: 'ja' }, c: { quality: '720p' } });
  });
});

describe('which subtitle track starts', () => {
  // Spider-Man: Brand New Day (DUAL release): sideloaded Arabic / Russian first, then the file's own 48 tracks
  const subs = [
    { index: 0, language: 'ara', label: 'Arabic' },
    { index: 1, language: 'rus', label: 'Russian' },
    { index: 6, language: 'eng', label: 'English (United Kingdom)' },
    { index: 8, language: 'eng', label: 'English (Signs & Songs)' },
    { index: 9, language: 'eng', label: 'English (SDH)' },
    { index: 12, language: 'spa', label: 'Spanish - Forced' },
    { index: 13, language: 'eng', label: 'English - Forced' },
  ];
  it('nothing unless the language calls for it (never the first track, never a file default)', () => {
    expect(startSubtitleTrack(subs, 'off', 'jpn')).toBe(-1);
    expect(startSubtitleTrack(subs, 'off', undefined)).toBe(-1);
  });
  it('a full track in the language, not Signs & Songs or Forced', () => {
    expect(startSubtitleTrack(subs, 'en', 'jpn')).toBe(6);
    expect(startSubtitleTrack([subs[3], subs[2]], 'en', 'jpn')).toBe(6);
  });
  it('with subtitles off, a forced track in the language being heard (foreign-language parts)', () => {
    expect(startSubtitleTrack(subs, 'off', 'eng')).toBe(13);
    expect(startSubtitleTrack(subs.slice(0, 6), 'off', 'eng')).toBe(-1);
  });
});

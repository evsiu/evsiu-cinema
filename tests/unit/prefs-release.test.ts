import { describe, expect, it } from 'vitest';
import { isOut, outLabel } from '../../shared/release';
import { DEFAULT_SETTINGS } from '../../shared/types';
import { effectivePrefs, withoutTitlePref, withTitlePref } from '../../shared/title-prefs';

describe('episode release dates', () => {
  const now = new Date(2026, 9, 25, 9, 0); // Sun 25 Oct 2026
  it('no date or a past / today date = out', () => {
    expect(isOut(undefined, now)).toBe(true);
    expect(isOut('2026-10-24', now)).toBe(true);
    expect(isOut('2026-10-25', now)).toBe(true);
    expect(isOut('2026-10-25T00:00:00.000Z', now)).toBe(true);
  });
  it('a later date is not out, and says when', () => {
    expect(isOut('2026-10-26', now)).toBe(false);
    expect(outLabel('2026-10-26', now)).toBe('tomorrow');
    expect(outLabel('2026-11-12', now)).toBe('Nov 12');
    expect(outLabel('2027-01-05', now)).toBe('Jan 5, 2027');
    expect(outLabel('2026-10-01', now)).toBe('');
  });
});

// the profile-defaults path ("Play in original language" off; the rule itself: language-rules.test.ts)
const PROFILE = { ...DEFAULT_SETTINGS, originalLanguage: false };
describe('per-title language / quality preferences', () => {
  it('defaults: English audio, subtitles off, auto quality', () => {
    expect(effectivePrefs(PROFILE, 't1')).toMatchObject({ audioLang: 'en', subtitleLang: 'off', quality: 'auto' });
  });
  it('an override applies to that title only; one equal to the default is dropped', () => {
    const a = withTitlePref(PROFILE, 't1', { audioLang: 'es', quality: '720p' });
    expect(effectivePrefs(a, 't1')).toMatchObject({ audioLang: 'es', quality: '720p' });
    expect(effectivePrefs(a, 't2').audioLang).toBe('en');
    const b = withTitlePref(a, 't1', { audioLang: 'en', quality: 'auto' });
    expect(b.titlePrefs).toEqual({});
  });
  it('profile defaults move titles without an override; reset removes the override', () => {
    const a = withTitlePref(PROFILE, 't1', { subtitleLang: 'fr' });
    const moved = { ...a, defaultAudioLang: 'ja' };
    expect(effectivePrefs(moved, 't1')).toMatchObject({ audioLang: 'ja', subtitleLang: 'fr' });
    expect(effectivePrefs(moved, 't9').audioLang).toBe('ja');
    expect(effectivePrefs(withoutTitlePref(moved, 't1'), 't1').subtitleLang).toBe('off');
  });
  it('keeps at most 300 titles, dropping the oldest', () => {
    let s = PROFILE;
    for (let i = 0; i < 320; i++) s = withTitlePref(s, `t${i}`, { audioLang: 'es' });
    expect(Object.keys(s.titlePrefs!)).toHaveLength(300);
    expect(s.titlePrefs!['t0']).toBeUndefined();
    expect(s.titlePrefs!['t319']).toBeDefined();
  });
});

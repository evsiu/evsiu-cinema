// Language and quality, per profile with a per-title override (Round 16). The profile's Settings hold the defaults
// (audio English, subtitles Off, quality Auto); a title page can change them for that title only. The player and both
// sources read the effective values here, so a choice made on a show page applies to every episode of that show.
import type { Settings, TitlePrefs } from './types';

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
];
/** audio only: no language preference — the file's own default (usually the original language) */
export const ORIGINAL_AUDIO = 'orig';

export const languageLabel = (code: string): string => (code === ORIGINAL_AUDIO ? 'Original' : code === 'off' ? 'Off' : LANGUAGES.find((l) => l.code === code)?.label ?? code);

export interface EffectivePrefs {
  audioLang: string;
  subtitleLang: string;
  quality: Settings['quality'];
}

export function effectivePrefs(s: Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'quality' | 'titlePrefs'>, titleId: string | undefined): EffectivePrefs {
  const o: TitlePrefs = (titleId && s.titlePrefs?.[titleId]) || {};
  return {
    audioLang: o.audioLang ?? s.defaultAudioLang ?? 'en',
    subtitleLang: o.subtitleLang ?? s.defaultSubtitleLang ?? 'off',
    quality: o.quality ?? s.quality ?? 'auto',
  };
}

const MAX_TITLES = 300;

/** the settings with this title's override changed; an override equal to the profile default is dropped, the oldest titles fall off */
export function withTitlePref<S extends Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'quality' | 'titlePrefs'>>(s: S, titleId: string, patch: TitlePrefs): S {
  const next: TitlePrefs = { ...(s.titlePrefs?.[titleId] ?? {}), ...patch };
  const base = { audioLang: s.defaultAudioLang ?? 'en', subtitleLang: s.defaultSubtitleLang ?? 'off', quality: s.quality ?? 'auto' };
  for (const k of Object.keys(next) as (keyof TitlePrefs)[]) if (next[k] === undefined || next[k] === base[k]) delete next[k];
  const all = { ...(s.titlePrefs ?? {}) };
  delete all[titleId];
  if (Object.keys(next).length) all[titleId] = next; // re-inserted last = most recent
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TITLES))) delete all[k];
  return { ...s, titlePrefs: all };
}

/** the settings without this title's override */
export function withoutTitlePref<S extends Pick<Settings, 'titlePrefs'>>(s: S, titleId: string): S {
  const all = { ...(s.titlePrefs ?? {}) };
  delete all[titleId];
  return { ...s, titlePrefs: all };
}

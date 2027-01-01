// The subtitle track a play starts with (the original-language rule: subtitles in your language only when the audio isn't).
// Kept apart from title-prefs.ts so it loads with the player, not on the first-load path.
import { lang3 } from './lang-codes';
import { sameSpoken, yourLanguage, type EffectivePrefs, type RuleSettings } from './title-prefs';

/**
 * The subtitle language once the audio track that plays is known: with the rule on, subtitles in your language only when that
 * audio isn't (a file without the original-language track plays your language: no subtitles). Otherwise the chosen setting.
 */
export function subtitleLangFor(eff: EffectivePrefs, s: Partial<RuleSettings>, audioLanguage: string | undefined, original?: string): string {
  if (!eff.autoSubs) return eff.subtitleLang;
  const heard = audioLanguage && lang3(audioLanguage) !== 'und' ? audioLanguage : original;
  if (!heard) return eff.subtitleLang;
  const mine = yourLanguage(s);
  return sameSpoken(heard, mine) ? 'off' : mine;
}

/**
 * The subtitle track to start with in a language: a full dialogue track before a Forced / "Signs & Songs" one (anime releases
 * often list the signs-only English track first, which shows almost nothing over Japanese audio). -1 when there is none.
 */
export function pickSubtitleTrack(tracks: { index: number; language: string; label?: string; dup?: boolean; variant?: string; translated?: unknown; online?: boolean }[], lang: string): number {
  if (!lang || lang === 'off') return -1;
  // the wished variant first (Brazilian for pt-br; Traditional / written Cantonese for a Cantonese speaker), then any of the language
  const want = lang.toLowerCase() === 'zh-yue' ? ['zh-yue', 'zh-hant'] : lang.toLowerCase() === 'zh-cmn' ? [] : [lang.toLowerCase()];
  const fit = (t: { variant?: string }) => (want.length && t.variant && want.includes(t.variant) ? 1 : 0);
  // a real track before a translated one (a translated track is the fallback when the title has none in the language)
  const rank = (t: { variant?: string; translated?: unknown; online?: boolean }) => fit(t) - (t.translated || t.online ? 2 : 0);
  const same = tracks.filter((t) => !t.dup && lang3(t.language) === lang3(lang)).sort((a, b) => rank(b) - rank(a));
  const partial = (t: { label?: string }) => /\b(forced|signs?|songs?)\b/i.test(t.label ?? '');
  return (same.find((t) => !partial(t)) ?? same[0])?.index ?? -1;
}

/**
 * The track to start on: a full track in the subtitle language; with subtitles off, only a FORCED track in the language being
 * heard (the lines for foreign-language parts of a film, e.g. Spanish dialogue in an English film). A file's own "default" flags
 * are never followed: nothing else shows unless picked.
 */
export function startSubtitleTrack(tracks: { index: number; language: string; label?: string; dup?: boolean; variant?: string; translated?: unknown; online?: boolean }[], lang: string, audioLanguage: string | undefined): number {
  const full = pickSubtitleTrack(tracks, lang);
  if (full >= 0 || !audioLanguage || lang3(audioLanguage) === 'und') return full;
  return tracks.find((t) => /\bforced\b/i.test(t.label ?? '') && lang3(t.language) === lang3(audioLanguage))?.index ?? -1;
}

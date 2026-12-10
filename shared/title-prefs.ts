// Language and quality, per profile with a per-title override (Round 16). The profile's Settings hold the defaults
// (audio English, subtitles Off, quality Auto); a title page can change them for that title only. The player and both
// sources read the effective values here, so a choice made on a show page applies to every episode of that show.
import type { Settings, TitlePrefs } from './types';
import { lang2, lang3 } from './quality/audio';
import { variantFit, VARIANTS } from './langvariant';

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'es-419', label: 'Spanish (Latin America)' },
  { code: 'es-es', label: 'Spanish (Spain)' },
  { code: 'fr', label: 'French' },
  { code: 'fr-fr', label: 'French (France)' },
  { code: 'fr-ca', label: 'French (Canada)' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'pt-br', label: 'Portuguese (Brazil)' },
  { code: 'pt-pt', label: 'Portuguese (Portugal)' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'zh-cmn', label: 'Mandarin' },
  { code: 'zh-yue', label: 'Cantonese' },
];
/** subtitles are written: Chinese splits by script (Simplified / Traditional), not by what is spoken */
export const SUB_LANGUAGES: { code: string; label: string }[] = [
  ...LANGUAGES.filter((l) => l.code !== 'zh-cmn' && l.code !== 'zh-yue'),
  { code: 'zh-hans', label: 'Chinese (Simplified)' },
  { code: 'zh-hant', label: 'Chinese (Traditional)' },
];
/** audio only: no language preference — the file's own default (usually the original language) */
export const ORIGINAL_AUDIO = 'orig';

export interface EffectivePrefs {
  audioLang: string;
  subtitleLang: string;
  quality: Settings['quality'];
  /** which rule decided audio / subtitles (for the title sheet's one-line explanation) */
  source?: 'title' | 'original' | 'profile';
  /** subtitles follow the audio that plays: in your language only when the audio isn't (subtitleLangFor) */
  autoSubs?: boolean;
}

// ---- language rule (Edison, 9 Dec 2026) ----
// Precedence: this title's own choice  >  "Play in original language" (default On)  >  the profile's two defaults.
// On: every title plays in its ORIGINAL language (TMDB original_language, resolved by the BFF at Play), with subtitles in
// your language only when that audio isn't already in it. Anime falls out of it (Japanese audio, subtitles in your language);
// an English film in an English profile plays with none. Off: your language's audio + the Subtitles setting, for every title.
// The original language of a title is remembered when its page or a session reports it (localStorage, so Continue Watching
// and the title sheet know it too).
const ORIG_KEY = 'evsiu.titleorig';
const origs = new Map<string, string>();
let loaded = false;
function loadOrigs() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ORIG_KEY) : null;
    if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) origs.set(k, v);
  } catch {
    /* no storage */
  }
}
/** called when a title's details or a play session carry its original language (ISO 639-1 / -2 or an English name) */
export function rememberOriginal(titleId: string | undefined, lang: string | undefined): void {
  const code = langCode(lang);
  if (!titleId || !code) return;
  loadOrigs();
  if (origs.get(titleId) === code) return;
  origs.delete(titleId);
  origs.set(titleId, code);
  while (origs.size > 600) origs.delete(origs.keys().next().value as string);
  try {
    localStorage.setItem(ORIG_KEY, JSON.stringify(Object.fromEntries(origs)));
  } catch {
    /* no storage */
  }
}
export function originalOf(titleId: string | undefined): string | undefined {
  if (!titleId) return undefined;
  loadOrigs();
  return origs.get(titleId);
}
/** 'ja' from 'ja' / 'jpn' / 'Japanese'; undefined for unknown / no language */
export function langCode(l: string | undefined): string | undefined {
  const x = (l ?? '').trim().toLowerCase();
  if (!x || ['xx', 'zxx', 'und', 'none', 'no language', 'unknown'].includes(x)) return undefined;
  const byName = [...LANGUAGES, ...SUB_LANGUAGES].find((o) => o.label.toLowerCase() === x)?.code;
  if (byName) return byName;
  const y = x.replace('_', '-');
  if (VARIANTS[y]) return y;
  // TMDB's original_language "cn" is Cantonese (Hong Kong films); "zh" is Chinese without saying which
  if (y === 'cn' || y === 'yue') return 'zh-yue';
  if (y === 'cmn') return 'zh-cmn';
  return /^[a-z]{2,3}$/.test(y) ? lang2(y) : undefined;
}

const asVariant = (c: string | undefined) => (c && VARIANTS[c.toLowerCase()] ? c.toLowerCase() : undefined);
/** two languages a listener hears as the same: one language, and not two dialects that need subtitles (Mandarin vs Cantonese) */
export function sameSpoken(a: string | undefined, b: string | undefined): boolean {
  if (lang3(a) !== lang3(b)) return false;
  return variantFit(asVariant(a), asVariant(b)) > 0 && variantFit(asVariant(b), asVariant(a)) > 0;
}

type RuleSettings = Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'quality' | 'titlePrefs' | 'originalLanguage'>;

/** the language the person watches in: their audio language ("Your language"), English when that is set to Original */
export function yourLanguage(s: Partial<RuleSettings>): string {
  const a = s.defaultAudioLang ?? 'en';
  return a === ORIGINAL_AUDIO ? (s.defaultSubtitleLang && s.defaultSubtitleLang !== 'off' ? s.defaultSubtitleLang : 'en') : a;
}

/** audio + subtitles before this title's own choice: the original-language rule, or the profile's two defaults */
export function baseLangs(s: Partial<RuleSettings>, original?: string): { audioLang: string; subtitleLang: string; source: 'original' | 'profile' } {
  if (s.originalLanguage !== false) {
    const mine = yourLanguage(s);
    // until the original language is known, subtitles are offered in your language; the audio that plays settles it
    return { audioLang: ORIGINAL_AUDIO, subtitleLang: original && sameSpoken(original, mine) ? 'off' : mine, source: 'original' };
  }
  return { audioLang: s.defaultAudioLang ?? 'en', subtitleLang: s.defaultSubtitleLang ?? 'off', source: 'profile' };
}

export function effectivePrefs(s: Partial<RuleSettings>, titleId: string | undefined, original: string | undefined = originalOf(titleId)): EffectivePrefs {
  const o: TitlePrefs = (titleId && s.titlePrefs?.[titleId]) || {};
  const base = baseLangs(s, original);
  const ruled = base.source === 'original';
  // a title's own audio choice keeps the rule's subtitles automatic (Japanese picked on a dub: subtitles on; English: off)
  const autoSubs = ruled && o.subtitleLang === undefined;
  const audioLang = o.audioLang ?? base.audioLang;
  const subtitleLang =
    o.subtitleLang ??
    (autoSubs && o.audioLang !== undefined && o.audioLang !== ORIGINAL_AUDIO ? (sameSpoken(o.audioLang, yourLanguage(s)) ? 'off' : yourLanguage(s)) : base.subtitleLang);
  return {
    audioLang,
    subtitleLang,
    quality: o.quality ?? s.quality ?? 'auto',
    source: o.audioLang !== undefined || o.subtitleLang !== undefined ? 'title' : base.source,
    ...(autoSubs ? { autoSubs: true } : {}),
  };
}

/** the audio language a fetch should prefer (POST /api/request `audioLang`): a title's own audio choice, or your language when the
 *  original-language rule is off; undefined = the arr's own order (it already wants the original-language audio) */
export function requestAudioLang(s: Partial<RuleSettings>, titleId: string): string | undefined {
  const own = s.titlePrefs?.[titleId]?.audioLang;
  const want = own ?? (s.originalLanguage === false ? s.defaultAudioLang ?? 'en' : undefined);
  return want && want !== ORIGINAL_AUDIO ? want : undefined;
}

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
export function pickSubtitleTrack(tracks: { index: number; language: string; label?: string; dup?: boolean; variant?: string }[], lang: string): number {
  if (!lang || lang === 'off') return -1;
  // the wished variant first (Brazilian for pt-br; Traditional / written Cantonese for a Cantonese speaker), then any of the language
  const want = lang.toLowerCase() === 'zh-yue' ? ['zh-yue', 'zh-hant'] : lang.toLowerCase() === 'zh-cmn' ? [] : [lang.toLowerCase()];
  const fit = (t: { variant?: string }) => (want.length && t.variant && want.includes(t.variant) ? 1 : 0);
  const same = tracks.filter((t) => !t.dup && lang3(t.language) === lang3(lang)).sort((a, b) => fit(b) - fit(a));
  const partial = (t: { label?: string }) => /\b(forced|signs?|songs?)\b/i.test(t.label ?? '');
  return (same.find((t) => !partial(t)) ?? same[0])?.index ?? -1;
}

/**
 * The track to start on: a full track in the subtitle language; with subtitles off, only a FORCED track in the language being
 * heard (the lines for foreign-language parts of a film, e.g. Spanish dialogue in an English film). A file's own "default" flags
 * are never followed: nothing else shows unless picked.
 */
export function startSubtitleTrack(tracks: { index: number; language: string; label?: string; dup?: boolean; variant?: string }[], lang: string, audioLanguage: string | undefined): number {
  const full = pickSubtitleTrack(tracks, lang);
  if (full >= 0 || !audioLanguage || lang3(audioLanguage) === 'und') return full;
  return tracks.find((t) => /\bforced\b/i.test(t.label ?? '') && lang3(t.language) === lang3(audioLanguage))?.index ?? -1;
}

const MAX_TITLES = 300;

/** the settings with this title's override changed; an override equal to the profile default is dropped, the oldest titles fall off */
export function withTitlePref<S extends Partial<RuleSettings>>(s: S, titleId: string, patch: TitlePrefs): S {
  const next: TitlePrefs = { ...(s.titlePrefs?.[titleId] ?? {}), ...patch };
  const cb = effectivePrefs({ ...s, titlePrefs: {} }, titleId);
  const base = { audioLang: cb.audioLang, subtitleLang: cb.subtitleLang, quality: s.quality ?? 'auto' };
  for (const k of Object.keys(next) as (keyof TitlePrefs)[]) if (next[k] === undefined || next[k] === base[k]) delete next[k];
  const all = { ...(s.titlePrefs ?? {}) };
  delete all[titleId];
  if (Object.keys(next).length) all[titleId] = next; // re-inserted last = most recent
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TITLES))) delete all[k];
  return { ...s, titlePrefs: all };
}

/** per-title overrides without their subtitle picks (an override left empty goes) */
export function dropSubtitlePicks(all: Record<string, TitlePrefs>): Record<string, TitlePrefs> {
  const out: Record<string, TitlePrefs> = {};
  for (const [k, v] of Object.entries(all)) {
    const { subtitleLang: _drop, ...rest } = v;
    if (Object.keys(rest).length) out[k] = rest;
  }
  return out;
}

/** the settings without this title's override */
export function withoutTitlePref<S extends Pick<Settings, 'titlePrefs'>>(s: S, titleId: string): S {
  const all = { ...(s.titlePrefs ?? {}) };
  delete all[titleId];
  return { ...s, titlePrefs: all };
}

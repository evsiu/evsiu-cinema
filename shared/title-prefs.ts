// Language and quality, per profile with a per-title override (Round 16). The profile's Settings hold the defaults
// (audio English, subtitles Off, quality Auto); a title page can change them for that title only. The player and both
// sources read the effective values here, so a choice made on a show page applies to every episode of that show.
import { baseTitleId } from './cut-id';
import type { Settings, TitlePrefs } from './types';
import { lang2, lang3 } from './lang-codes';
import { BASE_LANGS, variantFit, VARIANTS } from './langvariant';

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
  const byName = BASE_LANGS.find((b) => b[1].toLowerCase() === x)?.[0] ?? Object.keys(VARIANTS).find((k) => VARIANTS[k]!.label.toLowerCase() === x);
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

export type RuleSettings = Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'subtitleMode' | 'quality' | 'titlePrefs' | 'originalLanguage'>;

/** the language the person watches in: their audio language ("Your language"), English when that is set to Original */
export function yourLanguage(s: Partial<RuleSettings>): string {
  const a = s.defaultAudioLang ?? 'en';
  return a === ORIGINAL_AUDIO ? (s.defaultSubtitleLang && s.defaultSubtitleLang !== 'off' ? s.defaultSubtitleLang : 'en') : a;
}

/** when subtitles show by themselves; settings saved before the choice existed keep doing what they did */
export function subtitleMode(s: Partial<RuleSettings>): 'needed' | 'always' | 'off' {
  if (s.subtitleMode) return s.subtitleMode;
  if (s.originalLanguage !== false) return 'needed';
  return s.defaultSubtitleLang && s.defaultSubtitleLang !== 'off' ? 'always' : 'off';
}

/** audio + subtitles before this title's own choice: the original-language rule, or the profile's two defaults */
export function baseLangs(s: Partial<RuleSettings>, original?: string): { audioLang: string; subtitleLang: string; source: 'original' | 'profile' } {
  const mine = yourLanguage(s);
  const mode = subtitleMode(s);
  const always = s.defaultSubtitleLang && s.defaultSubtitleLang !== 'off' ? s.defaultSubtitleLang : mine;
  const subs = (needed: string): string => (mode === 'off' ? 'off' : mode === 'always' ? always : needed);
  if (s.originalLanguage !== false) {
    // until the original language is known, subtitles are offered in your language; the audio that plays settles it
    return { audioLang: ORIGINAL_AUDIO, subtitleLang: subs(original && sameSpoken(original, mine) ? 'off' : mine), source: 'original' };
  }
  return { audioLang: s.defaultAudioLang ?? 'en', subtitleLang: subs('off'), source: 'profile' };
}

export function effectivePrefs(s: Partial<RuleSettings>, titleId: string | undefined, original: string | undefined = originalOf(titleId)): EffectivePrefs {
  // (a film's other versions follow the film's own choices)
  const o: TitlePrefs = (titleId && s.titlePrefs?.[baseTitleId(titleId)]) || {};
  const base = baseLangs(s, original);
  // a title's own audio choice keeps the rule's subtitles automatic (Japanese picked on a dub: subtitles on; English: off)
  const autoSubs = subtitleMode(s) === 'needed' && o.subtitleLang === undefined;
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
  const own = s.titlePrefs?.[baseTitleId(titleId)]?.audioLang;
  const want = own ?? (s.originalLanguage === false ? s.defaultAudioLang ?? 'en' : undefined);
  return want && want !== ORIGINAL_AUDIO ? want : undefined;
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

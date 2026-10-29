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

export interface EffectivePrefs {
  audioLang: string;
  subtitleLang: string;
  quality: Settings['quality'];
  /** which rule decided audio / subtitles (for the title sheet's one-line explanation) */
  source?: 'title' | 'anime' | 'foreign' | 'profile';
}

// ---- language rules (round 24) ----
// Precedence: this title's own choice  >  its category's rule (anime / foreign-language)  >  the profile's default.
// A category is learned when a title's details load (the registry below; kept in localStorage so Continue Watching
// knows it too) — detection is TMDB facts only: Animation + (Japan | ja | "anime" keyword), or an original language
// other than English.
export type TitleCategory = 'anime' | 'foreign';
export const RULE_DEFAULT = 'default';
type Facts = { originalLanguage?: string; countries?: string[]; keywords?: string[] };

export function categoryOf(t: { genres?: string[]; facts?: Facts | null }): TitleCategory | undefined {
  const g = (t.genres ?? []).map((x) => x.toLowerCase());
  const f = t.facts ?? {};
  // TMDB facts carry names ("Japanese", "Japan") — codes ("ja", "JP") are accepted too
  const lang = (f.originalLanguage ?? '').trim().toLowerCase();
  const kw = (f.keywords ?? []).map((x) => x.toLowerCase());
  const japanese = lang === 'ja' || lang === 'japanese' || (f.countries ?? []).some((c) => /^(jp|japan)$/i.test(c.trim()));
  if (kw.includes('anime') || (g.includes('animation') && japanese)) return 'anime';
  const none = !lang || ['en', 'english', 'xx', 'zxx', 'none', 'no language', 'unknown'].includes(lang);
  return none ? undefined : 'foreign';
}

const CAT_KEY = 'evsiu.titlecat';
const cats = new Map<string, TitleCategory | ''>();
let loaded = false;
function loadCats() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CAT_KEY) : null;
    if (raw) for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, string>)) cats.set(k, v as TitleCategory | '');
  } catch {
    /* no storage */
  }
}
/** called when a title's details load */
export function rememberCategory(titleId: string, c: TitleCategory | undefined): void {
  loadCats();
  if (cats.get(titleId) === (c ?? '')) return;
  cats.delete(titleId);
  cats.set(titleId, c ?? '');
  while (cats.size > 400) cats.delete(cats.keys().next().value as string);
  try {
    localStorage.setItem(CAT_KEY, JSON.stringify(Object.fromEntries(cats)));
  } catch {
    /* no storage */
  }
}
export function categoryFor(titleId: string | undefined): TitleCategory | undefined {
  if (!titleId) return undefined;
  loadCats();
  return (cats.get(titleId) || undefined) as TitleCategory | undefined;
}

type RuleSettings = Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'quality' | 'titlePrefs' | 'animeAudioLang' | 'animeSubtitleLang' | 'foreignFilms'>;

/** audio + subtitles from the category rule, or the profile defaults */
export function baseLangs(s: Partial<RuleSettings>, cat?: TitleCategory): { audioLang: string; subtitleLang: string; source: 'anime' | 'foreign' | 'profile' } {
  const audio = s.defaultAudioLang ?? 'en';
  const subs = s.defaultSubtitleLang ?? 'off';
  if (cat === 'anime') {
    const a = s.animeAudioLang ?? 'ja';
    const sb = s.animeSubtitleLang ?? 'en';
    if (a !== RULE_DEFAULT || sb !== RULE_DEFAULT) return { audioLang: a === RULE_DEFAULT ? audio : a, subtitleLang: sb === RULE_DEFAULT ? subs : sb, source: 'anime' };
  }
  if (cat === 'foreign' && (s.foreignFilms ?? 'original') === 'original') {
    // original audio needs subtitles in the language the viewer watches in
    return { audioLang: ORIGINAL_AUDIO, subtitleLang: subs !== 'off' ? subs : audio !== ORIGINAL_AUDIO ? audio : 'en', source: 'foreign' };
  }
  return { audioLang: audio, subtitleLang: subs, source: 'profile' };
}

export function effectivePrefs(s: Partial<RuleSettings>, titleId: string | undefined, cat: TitleCategory | undefined = categoryFor(titleId)): EffectivePrefs {
  const o: TitlePrefs = (titleId && s.titlePrefs?.[titleId]) || {};
  const base = baseLangs(s, cat);
  // picking the audio language yourself on this title drops the category's subtitles with it (English audio needs none)
  const subsFollowCategory = o.audioLang === undefined || o.subtitleLang !== undefined || base.source === 'profile';
  return {
    audioLang: o.audioLang ?? base.audioLang,
    subtitleLang: o.subtitleLang ?? (subsFollowCategory ? base.subtitleLang : (s.defaultSubtitleLang ?? 'off')),
    quality: o.quality ?? s.quality ?? 'auto',
    source: o.audioLang !== undefined || o.subtitleLang !== undefined ? 'title' : base.source,
  };
}

const MAX_TITLES = 300;

/** the settings with this title's override changed; an override equal to the profile default is dropped, the oldest titles fall off */
export function withTitlePref<S extends Partial<RuleSettings>>(s: S, titleId: string, patch: TitlePrefs): S {
  const next: TitlePrefs = { ...(s.titlePrefs?.[titleId] ?? {}), ...patch };
  const cb = baseLangs(s, categoryFor(titleId));
  const base = { audioLang: cb.audioLang, subtitleLang: cb.subtitleLang, quality: s.quality ?? 'auto' };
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

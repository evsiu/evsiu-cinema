// Language and quality, per profile with a per-title override (Round 16). The profile's Settings hold the defaults
// (audio English, subtitles Off, quality Auto); a title page can change them for that title only. The player and both
// sources read the effective values here, so a choice made on a show page applies to every episode of that show.
import type { Settings, TitlePrefs } from './types';
import { lang3 } from './quality/audio';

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
const RULE_DEFAULT = 'default';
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
/**
 * Anime from what the library itself knows (the BFF at Play, so a title played straight from a row is recognised without its
 * page): an "Anime" genre or tag, or Animation made in Japan / titled in Japanese / whose file's own first audio is Japanese.
 */
export function animeFromLibrary(t: { genres?: (string | null)[] | null; tags?: (string | null)[] | null; countries?: (string | null)[] | null; originalTitle?: string | null; audioLangs?: (string | null | undefined)[] }): boolean {
  const low = (xs?: (string | null)[] | null) => (xs ?? []).filter((x): x is string => !!x).map((x) => x.trim().toLowerCase());
  const g = low(t.genres);
  if (g.includes('anime') || low(t.tags).includes('anime')) return true;
  if (!g.includes('animation')) return false;
  const japan = low(t.countries).some((c) => c === 'japan' || c === 'jp');
  // kana or CJK ideographs in the original title (a Chinese donghua also has ideographs, so it needs Japan or Japanese audio too)
  const kana = /[\u3040-\u30ff]/.test(t.originalTitle ?? '');
  const firstAudio = (t.audioLangs ?? []).find((l) => l && lang3(l) !== 'und');
  return japan || kana || (!!firstAudio && lang3(firstAudio) === 'jpn');
}

/**
 * What Play sends so the BFF can apply the anime rule itself: the rule's audio language, when the rule is on, this title has no
 * audio choice of its own and this device doesn't already know the title is anime (then the normal audio language carries it).
 */
export function animeAudioHint(s: Partial<RuleSettings>, titleId: string | undefined): string | undefined {
  if (s.animeRule === false || !titleId) return undefined;
  if (s.titlePrefs?.[titleId]?.audioLang !== undefined || categoryFor(titleId) === 'anime') return undefined;
  const a = baseLangs(s, 'anime');
  return a.source === 'anime' && a.audioLang !== ORIGINAL_AUDIO && a.audioLang !== baseLangs(s).audioLang && /^[a-z]{2,3}$/.test(a.audioLang) ? a.audioLang : undefined;
}

/**
 * The subtitle language once the audio track is known: the anime rule's subtitles go with its audio. When the file has no track
 * in that language (an English-only release), the person hears their own language, so the profile's subtitle default applies.
 */
export function subtitleLangFor(eff: EffectivePrefs, s: Partial<RuleSettings>, audioLanguage: string | undefined): string {
  if (eff.source !== 'anime' || eff.audioLang === ORIGINAL_AUDIO || !audioLanguage || lang3(audioLanguage) === 'und') return eff.subtitleLang;
  return lang3(audioLanguage) === lang3(eff.audioLang) ? eff.subtitleLang : (s.defaultSubtitleLang ?? 'off');
}

/**
 * The subtitle track to start with in a language: a full dialogue track before a Forced / "Signs & Songs" one (anime releases
 * often list the signs-only English track first, which shows almost nothing over Japanese audio). -1 when there is none.
 */
export function pickSubtitleTrack(tracks: { index: number; language: string; label?: string; dup?: boolean }[], lang: string): number {
  if (!lang || lang === 'off') return -1;
  const same = tracks.filter((t) => !t.dup && lang3(t.language) === lang3(lang));
  const partial = (t: { label?: string }) => /\b(forced|signs?|songs?)\b/i.test(t.label ?? '');
  return (same.find((t) => !partial(t)) ?? same[0])?.index ?? -1;
}

function categoryFor(titleId: string | undefined): TitleCategory | undefined {
  if (!titleId) return undefined;
  loadCats();
  return (cats.get(titleId) || undefined) as TitleCategory | undefined;
}

type RuleSettings = Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'quality' | 'titlePrefs' | 'animeRule' | 'animeAudioLang' | 'animeSubtitleLang' | 'foreignFilms'>;

/** audio + subtitles from the category rule, or the profile defaults */
export function baseLangs(s: Partial<RuleSettings>, cat?: TitleCategory): { audioLang: string; subtitleLang: string; source: 'anime' | 'foreign' | 'profile' } {
  const audio = s.defaultAudioLang ?? 'en';
  const subs = s.defaultSubtitleLang ?? 'off';
  if (cat === 'anime' && s.animeRule !== false) {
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

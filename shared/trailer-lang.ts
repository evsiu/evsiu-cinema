// Which language a preview trailer should be in (Edison, 14 Dec 2026: "same for trailer previews and banner previews": anime previews
// were English dubs). The trailer follows the same rule as playback: this title's own audio choice, else the original language while
// "Play in original language" is on, else your language. TMDB tags a video with its MARKET, not its audio, so the language you would
// hear is read from the tag and the name together (measured 14 Dec on 20 titles: "Official Trailer [Subtitled]" tagged English is the
// Japanese audio with English text burned in; "Dub Trailer" tagged English is English audio).
import type { Settings } from './types';
import { effectivePrefs, langCode, ORIGINAL_AUDIO } from './title-prefs';

/** the base language of a code ('zh-yue' → 'zh', TMDB's 'cn' → 'zh'); undefined for none / unknown */
export function baseLang(code: string | null | undefined): string | undefined {
  const c = langCode(code ?? undefined);
  return c ? c.split('-')[0] : undefined;
}

const DUB = /\b(dub(bed)?|doblad[oa]|doblaje|synchro|dublad[oa]|vf|vff|castellano|latino)\b|吹替|吹き替え|더빙/i;
const SUBBED = /\b(sub(s|bed|titled|titles)?|eng\s*sub|vostfr|vost|vose|vos|legendad[oa]|subtitulad[oa]|omu)\b|字幕|자막/i;

/** the language a viewer HEARS in this video, as far as its tag and name tell; undefined when nothing says */
export function spokenLang(v: { iso_639_1?: string | null; name?: string }, original: string | undefined): string | undefined {
  const tag = baseLang(v.iso_639_1);
  const name = v.name ?? '';
  // a dub: the market's language is the audio
  if (DUB.test(name)) return tag;
  // subtitled for a market: the original audio under that market's text
  if (SUBBED.test(name)) return baseLang(original) ?? tag;
  return tag;
}

/**
 * Rank of a video for a wanted language (lower is better), put ahead of every main-trailer rule:
 * 0 heard in the wanted language and made for it (no foreign text on it); 1 heard in it but made for another market (subtitled);
 * 2 heard in the original language, made for it; 3 heard in the original, subtitled for a market; 4 English or untagged; 5 the rest.
 */
export function langRank(v: { iso_639_1?: string | null; name?: string }, want: string | undefined, original: string | undefined): number {
  const w = baseLang(want);
  const o = baseLang(original);
  const heard = spokenLang(v, o);
  const tag = baseLang(v.iso_639_1);
  const foreignText = !!tag && !!heard && tag !== heard;
  if (w && heard === w) return foreignText ? 1 : 0;
  if (o && heard === o) return foreignText ? 3 : 2;
  if (!tag || tag === 'en') return 4;
  return 5;
}

export type TrailerLangSettings = Partial<Pick<Settings, 'defaultAudioLang' | 'defaultSubtitleLang' | 'originalLanguage' | 'titlePrefs' | 'quality'>>;

/**
 * The language this profile's preview of a title should be in: its own audio choice (any of the title's ids), else 'orig' while the
 * original-language rule is on, else your audio language. Returns a base language code, or 'orig'.
 */
export function trailerWant(s: TrailerLangSettings | null | undefined, titleIds: (string | undefined)[]): string {
  const set = s ?? {};
  const own = titleIds.map((id) => (id ? set.titlePrefs?.[id]?.audioLang : undefined)).find((x) => !!x);
  const a = own ?? effectivePrefs({ ...set, titlePrefs: {} }, undefined).audioLang;
  if (!a || a === ORIGINAL_AUDIO) return ORIGINAL_AUDIO;
  return baseLang(a) ?? ORIGINAL_AUDIO;
}

/** the concrete language for a want and a title's original language; undefined while the original isn't known */
export function resolveWant(want: string, original: string | undefined): string | undefined {
  return want === ORIGINAL_AUDIO ? baseLang(original) : baseLang(want);
}

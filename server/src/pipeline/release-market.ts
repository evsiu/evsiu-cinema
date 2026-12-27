// Copies made for viewers of another language (26 Dec 2026, Naruto Shippuden S01E01 on a friend's server: a French copy with French and
// Japanese audio and only French subtitles, for someone who reads English).
//
// A title in the viewer's own language is safe: a "MULTi" or "GERMAN.DL" copy still carries it. A title in another language (anime, a Korean
// show) is watched with subtitles, and a copy packed for France, Germany or Brazil brings that country's subtitles and dub, not the
// viewer's. Its name says so: MULTi (the French scene's word), VOSTFR, FRENCH, GERMAN.DL, LATINO, PT-BR...
//
// homeFirst() puts such copies behind the others. Picture quality comes first, so a copy moves ahead only when it is at most one resolution step below
// (1080p before a French 2160p, never a DVD copy before a French 1080p). Nothing is dropped: with no other copy the foreign one is still
// taken, and its subtitles are translated. Every kind of title goes through here, on every route (release-prefilter.ts chooseAndGrab, resolve-ahead.ts).
// RELEASE_MARKET=off turns it off.
import { VARIANTS } from '../../../shared/langvariant';
import { envOff } from '../envparse';
import { audioLanguages, isUpscale, langCode, releaseRes, releaseVariants } from './release-rank';
import { looksLikePack } from './hedged-search';
import type { TriageCandidate } from './release-triage';

export interface Market {
  /** the title's original language, any spelling the arr or TMDB uses */
  original?: string;
  /** the languages the people here watch in; English when nobody said otherwise */
  yours?: string[];
}

/** original sound with one country's subtitles */
const SUBS_FOR: [string, RegExp][] = [
  ['fr', /(?<![a-z0-9])(?:vost[ ._-]?fr|subfrench|fansub[ ._-]?fr)(?![a-z0-9])/i],
  ['es', /(?<![a-z0-9])(?:vose|subesp)(?![a-z0-9])/i],
  ['it', /(?<![a-z0-9])sub[ ._-]?ita(?![a-z0-9])/i],
  ['pt', /(?<![a-z0-9])legendado(?![a-z0-9])/i],
  ['pl', /(?<![a-z0-9])napisy(?:[ ._-]?pl)?(?![a-z0-9])/i],
  ['de', /(?<![a-z0-9])(?:ger|german)[ ._-]?sub(?:bed|s)?(?![a-z0-9])/i],
  ['sv', /(?<![a-z0-9])nordic(?:[ ._-]?subs?)?(?![a-z0-9])/i],
];
/** the Polish voice-over ("LEKTOR PL"), which the language words of release-rank.ts don't have */
const LEKTOR = /(?<![a-z0-9])lektor(?![a-z0-9])/i;
/** "MULTi" alone is French + original; "Multi-Audio" is what anime groups write for Japanese, English and more */
const MULTI_AUDIO = /(?<![a-z0-9])multi[ ._-](?:audio|lang(?:uage)?s?)(?![a-z0-9])/i;
const MANY_SUBS = /(?<![a-z0-9])(?:multi(?:ple)?[ ._-]?subs?(?:titles?)?|msubs?)(?![a-z0-9])/i;
const ENGLISH_SUBS = /(?<![a-z0-9])(?:e[ ._-]?subs?|eng(?:lish)?[ ._-]?sub(?:s|bed|titles?)?|vosta)(?![a-z0-9])/i;

/** is this copy packed for viewers of another language than the ones here? (pure) */
export function madeForElsewhere(title: string | null | undefined, m: Market): boolean {
  const t = title ?? '';
  const original = langCode(m.original);
  // what the title was made in is not known: a language in the name may be exactly that one
  if (!t || !original) return false;
  const yours = new Set((m.yours?.length ? m.yours : ['en']).map((x) => langCode(x) ?? x));
  const a = audioLanguages(t);
  for (const v of releaseVariants(t)) a.named.add(VARIANTS[v]!.base);
  if (LEKTOR.test(t)) a.named.add('pl');
  if ([...yours].some((y) => a.named.has(y))) return false;
  const foreign = [...a.named].filter((l) => l !== original);
  // "Dual audio" with no other language named is the original + English
  if (a.dual && !foreign.length && yours.has('en')) return false;
  if (yours.has(original)) return foreign.length > 0 && !a.multi && !a.dual && !a.named.has(original);
  const hasOriginal = a.multi || a.dual || a.named.has(original) || !a.named.size;
  if (hasOriginal && (MANY_SUBS.test(t) || (yours.has('en') && ENGLISH_SUBS.test(t)))) return false;
  if (foreign.length || SUBS_FOR.some(([l, rx]) => l !== original && !yours.has(l) && rx.test(t))) return true;
  return a.multi && !MULTI_AUDIO.test(t) && original !== 'fr' && !yours.has('fr');
}

/** resolution steps: DVD and unknown, 720p, 1080p, 2160p */
export const resStep = (title: string): number => {
  const r = releaseRes({ title });
  return r >= 2160 ? 3 : r >= 1080 ? 2 : r >= 720 ? 1 : 0;
};

/** may `home` be taken instead of the foreign copy `other`: at most one resolution step lower, no upscale, and a whole season never instead of one episode (pure) */
export const goodInstead = (home: string, other: string): boolean => (!isUpscale(home) || isUpscale(other)) && resStep(home) >= resStep(other) - 1 && (!looksLikePack(home) || looksLikePack(other));

export const marketOn = (env: NodeJS.ProcessEnv = process.env): boolean => !envOff((env.RELEASE_MARKET ?? 'on').toLowerCase());

/** the list with copies made for elsewhere behind the ones that can stand in for them; ranks follow the new order when it changed (pure) */
export function homeFirst(cands: TriageCandidate[], m: Market | undefined): TriageCandidate[] {
  if (!m || !marketOn()) return cands;
  const away = new Set(cands.filter((c) => madeForElsewhere(c.title, m)));
  if (!away.size) return cands;
  const left = [...cands];
  const out: TriageCandidate[] = [];
  while (left.length) {
    const head = left[0]!;
    const at = away.has(head) ? left.findIndex((c) => !away.has(c) && goodInstead(c.title, head.title)) : 0;
    out.push(...left.splice(Math.max(0, at), 1));
  }
  const moved = out.some((c, i) => c !== cands[i]);
  return out.map((c, i) => ({ ...c, ...(moved ? { rank: i } : {}), ...(away.has(c) ? { elsewhere: true } : {}) }));
}

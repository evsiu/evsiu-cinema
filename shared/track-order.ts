// The order of the audio and subtitle lists, on every device (Edison, 22 Dec 2026: "English subtitles should always be on the top of the
// list, and audio lists"): the profile's own language first (English unless they chose another), then English, then the rest. Never the
// language last picked for this title: a pick must not move the list under the person's finger.
import { lang3 } from './lang-codes';

interface Listed { index: number; language?: string; label?: string }

/** `az`: the other languages A to Z by name (subtitles: a film can carry 30 or more); without it they keep the file's order (audio) */
export function inYourOrder<T extends Listed>(tracks: readonly T[], yourLang: string | undefined, az = false): T[] {
  const mine = lang3(yourLang || 'en');
  const rank = (t: T, l = lang3(t.language || 'und')) => (l === mine ? 0 : l === 'eng' ? 1 : l === 'und' ? 3 : 2);
  // (sort keeps equal ones in their old order, on every engine since 2018)
  return [...tracks].sort((a, b) => rank(a) - rank(b) || (az ? (a.label ?? '').localeCompare(b.label ?? '') : 0));
}

/** a track's name without the file format ("English · Blu-ray (PGS)" → "English"): it says nothing to a viewer */
export const plainTrackName = (label: string): string => label.replace(/\s*[·,|–-]?\s*\(?\b(?:blu-?ray|dvd)?\s*\(?(?:hdmv\s+)?(?:pgs(?:sub)?|ass|ssa|srt|subrip|vob-?sub|webvtt|vtt)\b\)*/gi, '').trim() || label;

const PARTIAL = /\b(forced|signs?|songs?|commentary|sdh|cc)\b/i;
/** the subtitle list in two parts: one plain choice per language, and the other versions of those languages (SDH, Forced, Blu-ray pictures…) */
export function mainSubtitles<T extends Listed & { variant?: string; format?: string }>(rows: readonly T[]): { main: T[]; others: T[] } {
  const best = new Map<string, T>();
  const rank = (t: T) => (PARTIAL.test(t.label ?? '') ? 2 : 0) + (t.format === 'burn-in' ? 1 : 0);
  const key = (t: T) => `${lang3(t.language || 'und')}|${t.variant ?? ''}`;
  for (const t of rows) {
    const b = best.get(key(t));
    if (!b || rank(t) < rank(b)) best.set(key(t), t);
  }
  return { main: rows.filter((t) => best.get(key(t)) === t), others: rows.filter((t) => best.get(key(t)) !== t) };
}

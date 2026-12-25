// How the player's subtitle menu lists a title's tracks. Apart from shared/track-order.ts, which the app's first download holds: only the player needs this.
import { lang3 } from './lang-codes';

/** a track's name without the file format ("English · Blu-ray (PGS)" → "English"): it says nothing to a viewer */
export const plainTrackName = (label: string): string => label.replace(/\s*[·,|–-]?\s*\(?\b(?:blu-?ray|dvd)?\s*\(?(?:hdmv\s+)?(?:pgs(?:sub)?|ass|ssa|srt|subrip|vob-?sub|webvtt|vtt)\b\)*/gi, '').trim() || label;

const PARTIAL = /\b(forced|signs?|songs?|commentary|sdh|cc)\b/i;
/** the subtitle list in two parts: one plain choice per language, and the other versions of those languages (SDH, Forced, Blu-ray pictures…) */
export function mainSubtitles<T extends { index: number; language?: string; label?: string; variant?: string; format?: string }>(rows: readonly T[]): { main: T[]; others: T[] } {
  const best = new Map<string, T>();
  const rank = (t: T) => (PARTIAL.test(t.label ?? '') ? 2 : 0) + (t.format === 'burn-in' ? 1 : 0);
  const key = (t: T) => `${lang3(t.language || 'und')}|${t.variant ?? ''}`;
  for (const t of rows) {
    const b = best.get(key(t));
    if (!b || rank(t) < rank(b)) best.set(key(t), t);
  }
  return { main: rows.filter((t) => best.get(key(t)) === t), others: rows.filter((t) => best.get(key(t)) !== t) };
}

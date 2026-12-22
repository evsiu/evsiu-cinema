// The order of the audio and subtitle lists, on every device (Edison, 22 Dec 2026: "English subtitles should always be on the top of the
// list, and audio lists"): the profile's own language first (English unless they chose another), then English, then the rest. Never the
// language last picked for this title: a pick must not move the list under the person's finger.
import { lang3 } from './lang-codes';

interface Listed { index: number; language?: string; label?: string }

/** `az`: the other languages A to Z by name (subtitles: a film can carry 30 or more); without it they keep the file's order (audio) */
export function inYourOrder<T extends Listed>(tracks: readonly T[], yourLang: string | undefined, az = false): T[] {
  const mine = lang3(yourLang || 'en');
  const rank = (t: T): number => {
    const l = lang3(t.language ?? '');
    return l === mine ? 0 : l === 'eng' ? 1 : !l || l === 'und' ? 3 : 2;
  };
  return tracks
    .map((t, at) => ({ t, at }))
    .sort((a, b) => rank(a.t) - rank(b.t) || (az ? (a.t.label ?? '').localeCompare(b.t.label ?? '') : 0) || a.at - b.at)
    .map((x) => x.t);
}

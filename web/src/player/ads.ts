// Ad helpers: reading ad-break markers (shared/ad-cues.ts) and choosing which of your ads plays next.
export { cueFromTags, type CueState } from '../../../shared/ad-cues';

/** one ad at random, never the one that played last (`last`: the previous ad, also from an earlier break); a folder with a single ad repeats it */
export function pickAd<T extends { id: string }>(list: readonly T[], last?: string, rnd: () => number = Math.random): T | undefined {
  return pickAds(list, 1, last, rnd)[0];
}

/** `n` ads in random order, never the same one twice in a row (also across calls, via `last`) */
export function pickAds<T extends { id: string }>(list: readonly T[], n: number, last?: string, rnd: () => number = Math.random): T[] {
  const out: T[] = [];
  let prev = last;
  for (let i = 0; i < n && list.length; i++) {
    const pool = list.length > 1 ? list.filter((a) => a.id !== prev) : list;
    const a = pool[Math.floor(rnd() * pool.length)]!;
    out.push(a);
    prev = a.id;
  }
  return out;
}

/** how much past the time left an ad may run and still count as fitting (the cut is then within a few frames of its own end) */
export const FIT_SLACK_SEC = 0.3;
/**
 * The next ad of a live break whose time left is known: only an ad that FITS in it, so the channel's return never cuts one off.
 * Among those, one that lets the rest of the break be filled best (a small search over the ad lengths: the gap left at the very end is
 * as small as the folder allows), at random among equals. Undefined = no ad fits (the break holds the last frame until the channel is back).
 * Time left unknown, or no lengths known for the ads (older server): any ad, as before.
 */
export function pickFit<T extends { id: string; durSec?: number }>(list: readonly T[], leftSec: number | undefined, last?: string, rnd: () => number = Math.random): T | undefined {
  if (leftSec === undefined || !Number.isFinite(leftSec)) return pickAd(list, last, rnd);
  const known = list.filter((a) => (a.durSec ?? 0) > 0);
  if (!known.length) return pickAd(list, last, rnd);
  const fits = known.filter((a) => a.durSec! <= leftSec + FIT_SLACK_SEC);
  if (!fits.length) return undefined;
  const gapOf = bestGap([...new Set(known.map((a) => Math.round(a.durSec! * 10)))]);
  const score = new Map(fits.map((a) => [a.id, gapOf(Math.round((leftSec - a.durSec!) * 10))]));
  const best = Math.min(...score.values());
  return pickAd(fits.filter((a) => score.get(a.id)! <= best + 5), last, rnd); // within half a second of the best
}

/** the smallest gap (tenths of a second) a stretch of `t` tenths can be left with, filling it with ads of these lengths (tenths) */
function bestGap(lens: number[]): (t: number) => number {
  const slack = Math.round(FIT_SLACK_SEC * 10);
  const memo = new Map<number, number>();
  const go = (t: number): number => {
    if (t <= 0) return 0;
    const hit = memo.get(t);
    if (hit !== undefined) return hit;
    let g = t;
    for (const d of lens) if (d <= t + slack) { g = Math.min(g, go(t - d)); if (g === 0) break; }
    memo.set(t, g);
    return g;
  };
  return go;
}

/** Settings > Ads per break: how many ads a film's or episode's break plays (1-3; unset = 1) */
export const adsPerBreak = (st: { adsPerBreak?: number }): number => Math.max(1, Math.min(3, Math.round(Number(st.adsPerBreak) || 1)));

export const adClock = (sec: number): string => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}`;

let probeEl: HTMLVideoElement | null = null;
/** what this browser says about a type ('' = cannot play it) */
function canPlay(t: string): string {
  try {
    probeEl ??= document.createElement('video');
    return probeEl.canPlayType(t);
  } catch {
    return 'maybe';
  }
}

/**
 * The ads this browser can play: an ad the browser rules out by its type and codecs (a .mov or HEVC file in Firefox, VP9 on an old
 * iPhone) is left out up front instead of failing in the middle of a break. Imported ads are H.264 + AAC MP4 and pass everywhere the app
 * runs; a list without types (older server) is kept as it is.
 */
export function playableAds<T extends { type?: string; codecs?: string }>(list: readonly T[], test: (t: string) => string = canPlay): T[] {
  return list.filter((a) => {
    if (!a.type) return true;
    // QuickTime is the same ISO container as MP4: Chromium plays an H.264 .mov but answers '' for video/quicktime
    const type = a.type === 'video/quicktime' ? 'video/mp4' : a.type;
    return test(a.codecs ? `${type}; codecs="${a.codecs}"` : type) !== '';
  });
}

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

export const adClock = (sec: number): string => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}`;

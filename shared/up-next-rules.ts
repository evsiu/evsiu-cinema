// The rules of "Up Next" in one place, so the player, the server's play session, the Home rail and the tests agree.
//   1. Which episode is next        decideNext()      (TMDB's order wins; the library only fills in what TMDB cannot know)
//   2. When the credits start       creditsStart()    (a bad Outro marker must never cut an episode short)
//   3. Whether the card is showing  inCredits()
//   4. What happens at the end      endOfPlay()       (next episode / Still watching? / finale card / leave)
import type { NextResult } from './next-episode';

export interface EpRef {
  season: number;
  episode: number;
}
/** a Jellyfin episode's position, or null when its season or episode number is missing (the old code made that "season 1, episode 0") */
export function epRef(season: number | null | undefined, episode: number | null | undefined): EpRef | null {
  return Number.isInteger(season) && Number.isInteger(episode) && (season as number) >= 0 && (episode as number) >= 1 ? { season: season as number, episode: episode as number } : null;
}
export const isAfter = (a: EpRef, b: EpRef): boolean => a.season > b.season || (a.season === b.season && a.episode > b.episode);

export type NextDecision = { use: 'tmdb' } | { use: 'library' } | { use: 'none'; why: 'finale' | 'unaired' | 'special' | 'unknown' };

/**
 * `cur`: the episode that is playing (null when its numbers are missing); `lib`: the episode the library lists after it;
 * `tmdb`: TMDB's answer (null = TMDB unreachable / title not on TMDB).
 *  - TMDB names an aired episode: that one (the library's own pick only when it is the very same episode);
 *  - TMDB says finale / not aired / this is a special: nothing is prepared, except a library file that really comes LATER in the
 *    regular order (an extra TMDB does not list). After a special, only another special. Never a special after a regular episode,
 *    never an earlier episode (a mis-numbered file would loop);
 *  - no TMDB answer: the library's pick, if it is not before the current episode.
 */
export function decideNext(cur: EpRef | null, lib: EpRef | undefined, tmdb: NextResult | null): NextDecision {
  const libOk = !!lib && (!cur || isAfter(lib, cur)) && (!cur || cur.season === 0 ? lib!.season === 0 || !cur : lib!.season > 0);
  if (!cur) return lib ? { use: 'library' } : { use: 'none', why: 'unknown' };
  if (!tmdb) return libOk ? { use: 'library' } : { use: 'none', why: 'unknown' };
  if (tmdb.kind === 'episode') return lib && lib.season === tmdb.season && lib.episode === tmdb.episode ? { use: 'library' } : { use: 'tmdb' };
  return libOk ? { use: 'library' } : { use: 'none', why: tmdb.kind };
}

/** where the credits start: a trustworthy Outro marker, else a chapter called credits / outro / end in the last fifth, else undefined (the last 40 s) */
export function creditsStart(i: { dur: number; outroStartSec?: number; chapters: { name: string; startSec: number }[] }): number | undefined {
  const { dur } = i;
  if (!(dur > 0)) return undefined;
  // an Outro marker in the first 60 % (a mis-detected or mis-tagged segment) would cut the episode short: it is not trusted
  if (i.outroStartSec !== undefined && i.outroStartSec >= dur * 0.6 && i.outroStartSec < dur - 3) return i.outroStartSec;
  return i.chapters.find((c) => /credit|outro|\bend\b/i.test(c.name) && c.startSec > dur * 0.8 && c.startSec < dur - 3)?.startSec;
}
export function inCredits(t: number, dur: number, creditsAt: number | undefined): boolean {
  if (!(dur > 0)) return false;
  return creditsAt !== undefined ? t >= creditsAt : dur - t < Math.min(20, dur * 0.1);
}

export type EndAction = 'next' | 'still-watching' | 'finale' | 'leave';
/**
 * What the player does when an episode ends or the countdown reaches zero.
 *  streak: autoplayed episodes in a row (this one not counted yet); stillAfter: Settings "Still watching? after" (99 = never)
 */
export function endOfPlay(i: { hasNext: boolean; nextBlocked: boolean; auto: boolean; autoplayNext: boolean; streak: number; stillAfter: number; sleepEpisode: boolean }): EndAction {
  if (i.sleepEpisode) return 'leave';
  if (!i.hasNext) return 'finale';                           // the last episode, or a film: the end card
  if (i.nextBlocked) return 'leave';                         // not out yet: nothing to play, and the player must not sit on the last frame
  if (i.auto && !i.autoplayNext) return 'leave';
  if (i.auto && i.streak + 1 >= i.stillAfter) return 'still-watching';
  return 'next';
}

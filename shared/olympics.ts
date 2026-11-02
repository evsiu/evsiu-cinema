// The Games calendar behind the Olympics page. ESPN's public feed has no Olympics endpoint, so what the page can say for certain is
// the schedule of the Games themselves: which are next, when they open and close, and the sports on the programme. Dates are the
// IOC's published ones; the instants are UTC for the opening and closing day in the host's evening/morning, shown in the host's zone.
// Unit tested in tests/unit/olympics.test.ts.
import type { LiveChannel } from './types';

export type GamesKind = 'summer' | 'winter';
export interface Games { id: string; name: string; kind: GamesKind; para: boolean; city: string; opens: number; closes: number; zone: string }

export const GAMES: Games[] = [
  { id: 'oly-la28', name: 'Los Angeles 2028', kind: 'summer', para: false, city: 'Los Angeles, USA', opens: Date.UTC(2028, 6, 15, 3), closes: Date.UTC(2028, 6, 31, 3), zone: 'America/Los_Angeles' },
  { id: 'para-la28', name: 'Los Angeles 2028 Paralympics', kind: 'summer', para: true, city: 'Los Angeles, USA', opens: Date.UTC(2028, 7, 16, 3), closes: Date.UTC(2028, 7, 28, 3), zone: 'America/Los_Angeles' },
  { id: 'oly-fra30', name: 'French Alps 2030', kind: 'winter', para: false, city: 'French Alps, France', opens: Date.UTC(2030, 1, 1, 18), closes: Date.UTC(2030, 1, 17, 22), zone: 'Europe/Paris' },
  { id: 'para-fra30', name: 'French Alps 2030 Paralympics', kind: 'winter', para: true, city: 'French Alps, France', opens: Date.UTC(2030, 2, 1, 18), closes: Date.UTC(2030, 2, 10, 22), zone: 'Europe/Paris' },
  { id: 'oly-bne32', name: 'Brisbane 2032', kind: 'summer', para: false, city: 'Brisbane, Australia', opens: Date.UTC(2032, 6, 23, 10), closes: Date.UTC(2032, 7, 8, 12), zone: 'Australia/Brisbane' },
];

export type GamesPhase = 'live' | 'upcoming' | 'over';
export const phaseOf = (g: Games, now: number): GamesPhase => (now >= g.closes ? 'over' : now >= g.opens ? 'live' : 'upcoming');

/** the Games on right now (several can overlap: none do today, but the list handles it), in opening order */
export function gamesOn(now: number, list: Games[] = GAMES): Games[] {
  return list.filter((g) => phaseOf(g, now) === 'live').sort((a, b) => a.opens - b.opens);
}
/** the next Games to open; the Olympics and Paralympics of one host are separate entries so each gets its own countdown */
export function nextGames(now: number, list: Games[] = GAMES, para?: boolean): Games | undefined {
  return list.filter((g) => phaseOf(g, now) === 'upcoming' && (para === undefined || g.para === para)).sort((a, b) => a.opens - b.opens)[0];
}
/** the upcoming Games after the one shown, for the "after that" strip */
export function laterGames(now: number, count = 3, list: Games[] = GAMES): Games[] {
  const first = nextGames(now, list);
  return list.filter((g) => phaseOf(g, now) === 'upcoming' && g !== first).sort((a, b) => a.opens - b.opens).slice(0, count);
}
/** whole days from `now` until the Games open (0 once they have) */
export function daysUntil(g: Games, now: number): number {
  return Math.max(0, Math.floor((g.opens - now) / 86_400_000));
}
/** "July 14, 2028" in the host's zone: the opening ceremony is an evening there, which is already the next day in UTC */
export function openingLabel(g: Games, which: 'opens' | 'closes' = 'opens'): string {
  return new Date(g[which]).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: g.zone });
}
/** day number of the Games on `now` (1-based, from the opening) and its length in days, for "Day 4 of 17" */
export function dayOfGames(g: Games, now: number): { day: number; of: number } {
  const dayMs = 86_400_000;
  const of = Math.ceil((g.closes - g.opens) / dayMs);
  return { day: Math.max(1, Math.min(of, Math.floor((now - g.opens) / dayMs) + 1)), of };
}

// ---- what the guide airs ----
export const OLY_RE = /olympi|paralymp/i;
/** channels airing Olympic or Paralympic coverage at `now`: a programme with the word in its title that has started and not ended, or a channel named for it */
export function olyOnNow(channels: LiveChannel[] | undefined, now: number): LiveChannel[] {
  return (channels ?? []).filter((c) => OLY_RE.test(c.name) || c.programs.some((p) => OLY_RE.test(p.title) && Date.parse(p.start) <= now && Date.parse(p.end) > now));
}

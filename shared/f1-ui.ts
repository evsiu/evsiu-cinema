// Pure helpers for the Formula 1 page: championship movement, next/last race, session times, the starting grid and countdown parts.
// Unit tested in tests/unit/f1-ui.test.ts. Every figure comes from the season it is given; nothing is invented.
import type { F1Driver, F1Result, F1Round, F1Season, F1Session } from './sports';

/** places gained (+) or lost (-) in the table by the last completed round, per key: rank before that round minus rank now.
 *  Needs two or more rounds of progression; with fewer everyone is 0 (no arrows). Ties keep the incoming (already sorted) order. */
export function tableMoves<T>(rows: T[], key: (r: T) => string, prog: (r: T) => number[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  const len = Math.max(0, ...rows.map((r) => prog(r)?.length ?? 0));
  if (len < 2) {
    for (const r of rows) out.set(key(r), 0);
    return out;
  }
  const before = rows.map((r, i) => ({ k: key(r), i, p: prog(r)?.[len - 2] ?? 0 })).sort((a, b) => b.p - a.p || a.i - b.i);
  const was = new Map(before.map((b, rank) => [b.k, rank]));
  rows.forEach((r, now) => out.set(key(r), (was.get(key(r)) ?? now) - now));
  return out;
}
export const driverMoves = (d: F1Driver[]): Map<string, number> => tableMoves(d, (x) => x.id, (x) => x.progression);
export const teamMoves = (t: NonNullable<F1Season['constructors']>): Map<string, number> => tableMoves(t, (x) => x.name, (x) => x.progression);

/** "▲2" / "▼1" / "–" */
export function moveLabel(n: number): string {
  return n > 0 ? `▲${n}` : n < 0 ? `▼${-n}` : '–';
}

/** the round to lead with: the first not done (the weekend in progress counts until the next one is nearer than its start + 3 h), else undefined at season's end */
export function nextRound(rounds: F1Round[]): F1Round | undefined {
  return rounds.find((r) => !r.done);
}
export function lastRound(rounds: F1Round[]): F1Round | undefined {
  let out: F1Round | undefined;
  for (const r of rounds) if (r.done) out = r;
  return out;
}

/** the sessions of a round; when the feed lists none but the race date is known, a date-only Race entry is not an instant, so [] */
export function sessionsFor(r: F1Round | undefined): F1Session[] {
  return r?.sessions ?? [];
}
/** the first session that has not started yet (or the one running: started less than `liveMs` ago) */
export function nextSession(list: F1Session[], now: number, liveMs = 2 * 3_600_000): F1Session | undefined {
  return list.find((s) => Date.parse(s.start) + liveMs > now);
}
export function sessionState(s: F1Session, now: number, liveMs = 2 * 3_600_000): 'done' | 'live' | 'next' {
  const t = Date.parse(s.start);
  return t + liveMs <= now ? 'done' : t <= now ? 'live' : 'next';
}

/** days / hours / minutes until `to` (zeros once past) */
export function countdown(to: number, now: number): { d: number; h: number; m: number; over: boolean } {
  const ms = Math.max(0, to - now);
  return { d: Math.floor(ms / 86_400_000), h: Math.floor(ms / 3_600_000) % 24, m: Math.floor(ms / 60_000) % 60, over: ms === 0 };
}

/** "Sat 14 Mar · 10:00" in the viewer's zone (or the given IANA zone). Locale-fixed so TV and phone read alike. */
export function sessionTime(iso: string, timeZone?: string): { day: string; time: string } {
  const d = new Date(iso);
  const o = timeZone ? { timeZone } : {};
  const day = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...o });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...o });
  return { day, time };
}

/** the starting grid of a race, from the results it already has: grid slot order, pit-lane starts (grid 0) last */
export function startingGrid(results: F1Result[]): F1Result[] {
  return [...results].sort((a, b) => (a.grid || 99) - (b.grid || 99) || (Number(a.pos) || 99) - (Number(b.pos) || 99));
}

/** the driver with the race's fastest lap: the feed's rank 1, else the quickest time shown */
export function fastestLap(results: F1Result[]): F1Result | undefined {
  const ranked = results.find((r) => r.flRank === 1);
  if (ranked) return ranked;
  const secs = (t: string) => {
    const m = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(t);
    return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : NaN;
  };
  let best: F1Result | undefined;
  for (const r of results) if (r.fastest && Number.isFinite(secs(r.fastest)) && (!best || secs(r.fastest) < secs(best.fastest!))) best = r;
  return best;
}

/** the gap column of a result: the leader shows the race time, others the "+x.xxx" gap, lapped or retired cars their status */
export function gapLabel(r: F1Result, i: number): string {
  if (i === 0 && r.time) return r.time;
  if (r.time.startsWith('+')) return r.time;
  return r.time || r.status;
}

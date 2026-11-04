// Descriptive "recent chances" (soccer) and scoring runs (basketball). NOT predictive claims. Pure, deterministic.
export interface Shot { minute: number; home: boolean; xg: number }
/** home-minus-away exponentially decayed xG over the last `win` minutes (inclusive of `minute`, exclusive of minute-win). */
export function recentChances(shots: Shot[], minute: number, tau = 5, win = 15): number {
  let v = 0;
  for (const s of shots) if (minute - win < s.minute && s.minute <= minute) v += (s.home ? 1 : -1) * s.xg * Math.exp(-(minute - s.minute) / tau);
  return v;
}
export interface ScoreEvent { team: 'home' | 'away'; pts: number; i: number }
export interface Run { team: 'home' | 'away'; pts: number; n: number; start: number; end: number }
/** unanswered scoring: maximal consecutive scoring events by the same team */
export function scoringRuns(events: ScoreEvent[]): Run[] {
  const out: Run[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && last.team === e.team) { last.pts += e.pts; last.n += 1; last.end = e.i; } else out.push({ team: e.team, pts: e.pts, n: 1, start: e.i, end: e.i });
  }
  return out;
}
/** label only runs of at least `min` points ("10-0 run") */
export const notableRuns = (runs: Run[], min = 8): Run[] => runs.filter((r) => r.pts >= min);
/** score events from a (home, away) running-score series. DATA RULE: ESPN play lists sometimes show a score that drops back for a play or two (out-of-order rows, 1 to 4 times in 20 sampled NBA games); the running maximum is used, so a decrease never creates or removes points and the events always sum to the final score. A play that raises both scores emits two events (home first). */
export function eventsFromScores(series: Array<[number, number]>): ScoreEvent[] {
  const ev: ScoreEvent[] = []; let ph = 0, pa = 0;
  series.forEach(([h, a], i) => {
    if (h > ph) { ev.push({ team: 'home', pts: h - ph, i }); ph = h; }
    if (a > pa) { ev.push({ team: 'away', pts: a - pa, i }); pa = a; }
  });
  return ev;
}

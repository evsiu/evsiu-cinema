// Percentile and rank context. Mid-rank percentile (ties count half) = scipy percentileofscore(kind='mean'), which keeps the median at exactly 50 and is symmetric.
export function percentileRank(values: number[], v: number, higherIsBetter = true): number | undefined {
  const xs = values.filter((x) => Number.isFinite(x)); if (!xs.length || !Number.isFinite(v)) return undefined;
  let lt = 0, eq = 0; for (const x of xs) { if (x < v) lt++; else if (x === v) eq++; }
  const p = ((lt + 0.5 * eq) / xs.length) * 100; return higherIsBetter ? p : 100 - p;
}
/** competition rank ("T-3" for a tie): 1 + number strictly better. */
export function rankOf(values: number[], v: number, higherIsBetter = true): { rank: number; tied: boolean; of: number } | undefined {
  const xs = values.filter((x) => Number.isFinite(x)); if (!xs.length || !xs.includes(v)) return undefined;
  const better = xs.filter((x) => (higherIsBetter ? x > v : x < v)).length; const same = xs.filter((x) => x === v).length;
  return { rank: better + 1, tied: same > 1, of: xs.length };
}
export const rankLabel = (r: { rank: number; tied: boolean; of: number }) => `${r.tied ? 'T-' : ''}${r.rank} of ${r.of}`;
export interface Qual { min: number; unit: string }
/** official-style qualifier thresholds: MLB 3.1 PA per team game (batting), 1.0 IP per team game (ERA); NFL passer rating 14 attempts per team game. Everything else: set per feed, default none. */
export const qualifier = { mlbBatting: (teamGames: number) => 3.1 * teamGames, mlbPitching: (teamGames: number) => 1.0 * teamGames, nflPassing: (teamGames: number) => 14 * teamGames } as const;
/** pool for percentile bars: only qualified players enter the pool; a player below the minimum gets no bar (undefined), never a percentile from a tiny sample */
export function poolPercentile(pool: Array<{ value: number; sample: number }>, me: { value: number; sample: number }, minSample: number, higherIsBetter = true): number | undefined {
  if (me.sample < minSample) return undefined;
  return percentileRank(pool.filter((p) => p.sample >= minSample).map((p) => p.value), me.value, higherIsBetter);
}

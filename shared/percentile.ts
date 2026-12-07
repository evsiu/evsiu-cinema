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

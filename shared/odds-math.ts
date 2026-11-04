// Odds maths: price conversion and de-vig (multiplicative, additive, power, Shin). Pure functions, no I/O. Ported from the validated reference (models-report section 2).
export type DevigMethod = 'multiplicative' | 'additive' | 'power' | 'shin';
export interface Devig { fair: number[]; margin: number; method: DevigMethod; fellBackTo?: DevigMethod; param?: number }

/** American price -> decimal. +150 -> 2.5, -200 -> 1.5. undefined for non-finite or |a| < 100 (0, 50 and so on are not American prices). */
export function americanToDecimal(a: number): number | undefined {
  if (!Number.isFinite(a) || Math.abs(a) < 100) return undefined;
  return a > 0 ? 1 + a / 100 : 1 + 100 / -a;
}
/** decimal -> American, rounded to a whole price (the way books print it). 2.5 -> +150, 1.5 -> -200. */
export function decimalToAmerican(d: number): number | undefined {
  if (!Number.isFinite(d) || d <= 1) return undefined;
  return Math.round(d >= 2 ? (d - 1) * 100 : -100 / (d - 1));
}
/** fractional "5/2" or (5, 2) -> decimal 3.5 */
export function fractionalToDecimal(num: number | string, den?: number): number | undefined {
  if (typeof num === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*[/-]\s*(\d+(?:\.\d+)?)\s*$/.exec(num);
    if (!m) return undefined;
    return fractionalToDecimal(Number(m[1]), Number(m[2]));
  }
  if (den === undefined || den <= 0 || num < 0 || !Number.isFinite(num)) return undefined;
  return 1 + num / den;
}
/** raw implied chance of a decimal price (margin included) */
export const impliedFromDecimal = (d: number): number => 1 / d;
/** sum of the raw implied chances ("book sum"); the overround is this minus 1 */
export const bookSum = (p: number[]): number => p.reduce((a, b) => a + b, 0);
/** the price with no margin for a chance: 0.5 -> decimal 2.0 */
export const fairDecimal = (p: number): number | undefined => (p > 0 && p <= 1 ? 1 / p : undefined);
export const fairAmerican = (p: number): number | undefined => { const d = fairDecimal(p); return d === undefined ? undefined : p === 1 ? undefined : decimalToAmerican(d); };

const valid = (p: number[]): boolean => p.length >= 2 && p.every((x) => Number.isFinite(x) && x > 0 && x < 1.0000001);

export function multiplicative(p: number[]): number[] { const s = bookSum(p); return p.map((x) => x / s); }
/** equal margin taken off every outcome; undefined when that would push a long shot to <= 0 */
export function additive(p: number[]): number[] | undefined {
  const m = (bookSum(p) - 1) / p.length; const q = p.map((x) => x - m);
  return q.every((x) => x > 0) ? q : undefined;
}
/** power method: p_i^k with k solved so the set sums to 1 (k > 1 when there is a margin) */
export function power(p: number[]): { fair: number[]; k: number } {
  let lo = 1e-6, hi = 200;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (p.reduce((a, x) => a + x ** mid, 0) - 1 > 0) lo = mid; else hi = mid; }
  const k = (lo + hi) / 2; const q = p.map((x) => x ** k); const s = bookSum(q);
  return { fair: q.map((x) => x / s), k };
}
/** Shin (1993), in the form of Strumbelj (2014). z = the estimated share of insider money. */
export function shin(p: number[]): { fair: number[]; z: number } {
  const b = bookSum(p);
  const probs = (z: number) => p.map((x) => (Math.sqrt(z * z + (4 * (1 - z) * x * x) / b) - z) / (2 * (1 - z)));
  const f = (z: number) => bookSum(probs(z)) - 1;
  if (f(0) <= 0) return { fair: multiplicative(p), z: 0 };
  let lo = 0, hi = 0.999999;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  const z = (lo + hi) / 2; const q = probs(z); const s = bookSum(q);
  return { fair: q.map((x) => x / s), z };
}

/** remove the margin from raw implied chances (2 or more outcomes). Always returns chances that sum to 1 (+-1e-9) or undefined for bad input. */
export function devig(implied: number[], method: DevigMethod = 'multiplicative'): Devig | undefined {
  if (!valid(implied)) return undefined;
  const margin = bookSum(implied) - 1;
  if (method === 'additive') { const a = additive(implied); if (a) return { fair: a, margin, method }; return { fair: multiplicative(implied), margin, method, fellBackTo: 'multiplicative' }; }
  if (method === 'power') { const r = power(implied); return { fair: r.fair, margin, method, param: r.k }; }
  if (method === 'shin') { const r = shin(implied); return { fair: r.fair, margin, method, param: r.z }; }
  return { fair: multiplicative(implied), margin, method };
}

export interface Market { prices: number[]; implied: number[]; fair: number[]; margin: number; method: DevigMethod; fellBackTo?: DevigMethod }
/** n-way market from American prices (home, [draw,] away ...). Two-way: multiplicative (methods agree to <0.001 at these margins). Three-way (soccer 1X2): Shin. */
export function fromAmerican(prices: number[], method?: DevigMethod): Market | undefined {
  const dec = prices.map(americanToDecimal);
  if (dec.some((d) => d === undefined)) return undefined;
  const implied = (dec as number[]).map(impliedFromDecimal);
  const m = method ?? (prices.length >= 3 ? 'shin' : 'multiplicative');
  const d = devig(implied, m);
  if (!d) return undefined;
  return { prices, implied, fair: d.fair, margin: d.margin, method: d.method, ...(d.fellBackTo ? { fellBackTo: d.fellBackTo } : {}) };
}
/** soccer: ESPN gives home, draw, away American prices. The draw is part of the market: dropping it overstates home by ~14 points on average (Pinnacle 2017-2026, n=17081). */
export const fromMoneylines3 = (home: number, draw: number, away: number, method?: DevigMethod): Market | undefined => fromAmerican([home, draw, away], method);
export const fromMoneylines2 = (home: number, away: number, method?: DevigMethod): Market | undefined => fromAmerican([home, away], method);

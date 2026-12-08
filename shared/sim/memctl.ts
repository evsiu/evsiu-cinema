// The elastic memory controller's decision function — pure, no Node APIs, shared by the BFF (server/src/playback/memctl.ts,
// which feeds it MemAvailable / cgroup / PSI every 2 s) and the pressure simulation (shared/sim/memory.ts).
// See server/src/playback/memctl.ts for the rules in prose.

export interface MemParams {
  /** never below / above (bytes). The pinned tier is separate and not part of this budget */
  minBytes: number;
  maxBytes: number;
  /** PSI some (%) thresholds */
  psiShrink: number;
  psiStop: number;
  psiCalm: number;
  /** no growth for this long after any pressure (ms) */
  holdMs: number;
  /** PSI avg10 must stay under psiCalm this long before growing (ms) */
  calmMs: number;
  /** multiplicative decrease */
  shrinkFactor: number;
  /** growth per tick: this fraction of the gap to the headroom, at least minStepBytes */
  growFrac: number;
  minStepBytes: number;
  /** after a pressure-driven shrink, growth stops at ceilingFrac × the budget that met pressure, for ceilingMs */
  ceilingFrac: number;
  ceilingMs: number;
}

export const DEFAULT_MEM_PARAMS: MemParams = {
  minBytes: 0,
  maxBytes: 200e9,
  psiShrink: 0.5,
  psiStop: 5,
  psiCalm: 0.1,
  holdMs: 30_000,
  calmMs: 10_000,
  shrinkFactor: 0.6,
  growFrac: 0.5,
  minStepBytes: 256 * 1024 * 1024,
  ceilingFrac: 0.9,
  ceilingMs: 10 * 60_000,
};

export interface MemInput {
  /** ms */
  t: number;
  /** min over sources of (available − floor), bytes; negative = below the floor. null = no source readable */
  headroom: number | null;
  /** PSI some avg10 (%) */
  psi10: number;
  /** PSI some over the last interval from `total` (%), reacts faster than avg10 */
  psiNow?: number;
}

export type MemMode = 'init' | 'burst' | 'steady' | 'hold' | 'follow' | 'shrink' | 'stop' | 'floor' | 'blind';

export interface MemState {
  t: number;
  budget: number;
  prefetch: boolean;
  mode: MemMode;
  /** last tick with pressure (PSI over psiShrink, or below the floor) */
  lastPressure: number;
  /** first tick of the current calm stretch (PSI avg10 under psiCalm), or null */
  calmSince: number | null;
  /** growth cap after a pressure shrink, and until when */
  ceiling: number | null;
  ceilingUntil: number;
  shrinks: number;
  /** the budget before the last tick's (the level that did not yet draw pressure) */
  prev: number;
}

export const initialMemState = (p: MemParams, t = 0, budget = p.minBytes): MemState => ({
  t, budget: Math.max(p.minBytes, Math.min(p.maxBytes, budget)), prefetch: true, mode: 'init', lastPressure: -Infinity, calmSince: null, ceiling: null, ceilingUntil: -Infinity, shrinks: 0, prev: Math.max(p.minBytes, Math.min(p.maxBytes, budget)),
});

export function step(s: MemState, i: MemInput, p: MemParams = DEFAULT_MEM_PARAMS): MemState {
  const n: MemState = { ...s, t: i.t, prev: s.budget };
  const clampB = (b: number) => Math.max(p.minBytes, Math.min(p.maxBytes, b));
  if (i.headroom === null) {
    // nothing readable (dev box without /proc): hold the current budget, keep prefetching only if not under PSI stop
    n.mode = 'blind';
    n.prefetch = i.psi10 < p.psiStop;
    return n;
  }
  // shrink on what is happening now (the instantaneous rate from `total`; avg10 when that is all we have): avg10 is a
  // 10 s average and would keep shrinking for many ticks after the pressure is gone. Prefetch stops on either.
  const now = i.psiNow ?? i.psi10;
  const worst = Math.max(i.psi10, now);
  const cap = clampB(i.headroom);
  const below = i.headroom < 0;
  const pressure = now >= p.psiShrink || below;
  if (pressure) {
    const before = s.budget;
    n.budget = clampB(Math.min(s.budget * p.shrinkFactor, cap));
    n.lastPressure = i.t;
    n.calmSince = null;
    if (before > n.budget) n.shrinks++;
    // remember where pressure first hit in this episode: for ceilingMs growth stops at the last level that did not
    // draw pressure (and below 90 % of the one that did); each new episode can only lower it → no sawtooth
    const episodeStart = s.lastPressure < s.t;
    if (now >= p.psiShrink && before > p.minBytes && (episodeStart || n.ceiling === null)) {
      const active = s.ceiling !== null && i.t < s.ceilingUntil ? s.ceiling : Infinity;
      n.ceiling = Math.max(p.minBytes, Math.min(active, s.prev, before * p.ceilingFrac));
      n.ceilingUntil = i.t + p.ceilingMs;
    }
    if (worst >= p.psiStop || below) {
      n.prefetch = false;
      n.mode = below && worst < p.psiStop ? 'floor' : 'stop';
    } else n.mode = 'shrink';
    return n;
  }
  if (worst >= p.psiStop) {
    // avg10 still high from a spike that is over: no new prefetch, but no further shrinking either
    n.prefetch = false;
    n.mode = 'stop';
    n.calmSince = null;
    if (s.budget > cap) n.budget = cap;
    return n;
  }
  n.calmSince = i.psi10 < p.psiCalm ? s.calmSince ?? i.t : null;
  if (s.budget > cap) {
    n.budget = cap;
    n.mode = 'follow';
  }
  // the very first reading without pressure counts as calm: burst at once instead of idling for calmMs after a restart
  const calm = s.mode === 'init' || (n.calmSince !== null && i.t - n.calmSince >= p.calmMs && i.t - s.lastPressure >= p.holdMs);
  if (!calm) {
    if (n.mode !== 'follow') n.mode = 'hold';
    return n;
  }
  n.prefetch = true;
  if (n.ceiling !== null && i.t >= n.ceilingUntil) n.ceiling = null;
  const top = Math.min(cap, n.ceiling ?? Infinity);
  // a dead band of a quarter step: no chatter around a headroom that moves by a few bytes
  if (n.budget < top - p.minStepBytes / 4) {
    n.budget = clampB(Math.min(top, n.budget + Math.max(p.minStepBytes, (top - n.budget) * p.growFrac)));
    n.mode = n.budget >= top ? 'steady' : 'burst';
  } else if (n.mode !== 'follow') n.mode = 'steady';
  return n;
}


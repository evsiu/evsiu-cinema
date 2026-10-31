// What "progress" means on the Preparing screen, and which glass tiles it lights.
//
// Two real signals feed it (nothing is invented):
//   1. the pipeline step Radarr / Sonarr / Seerr report: requested, finding a source, source found, connected,
//      added to the library, ready;
//   2. while a release is really loading (step "found"), the measured share of its bytes (shared/prepare-eta.ts).
// Each step owns a band of the wall. Inside the loading band the measured fraction moves the count; with no
// measurement the count waits at the start of the band (the wall does not creep on a guess). The last few tiles
// stay dark until the step is really "ready", so a full wall always means "you can play".
//
// The tiles light in a seeded random order with a gentle lean from the ground upwards (the Maison Hermès facade
// lights floor by floor, but every block in a floor has its own moment). The same title always lights the same way.

/** where each of the six steps puts the wall (0..1), in step order */
export const STEP_FLOOR = [0.04, 0.14, 0.3, 0.88, 0.95, 1] as const;
/** the loading band: from "source found" up to "connected" */
const LOAD_FROM = STEP_FLOOR[2];
const LOAD_TO = 0.85;
/** the share of tiles that only light when the step is "ready" */
export const HOLD_BACK = 0.03;

export interface ProgressIn {
  /** 0-based index of the furthest step reached (0 requested … 5 ready) */
  stepIdx: number;
  /** the real measured fraction 0..1 while a release loads; undefined when nothing is measurable */
  measured?: number;
  ready?: boolean;
}

export function prepareProgress(i: ProgressIn): number {
  if (i.ready) return 1;
  const idx = Math.max(0, Math.min(STEP_FLOOR.length - 1, Math.floor(i.stepIdx)));
  if (idx === 2 && i.measured !== undefined && Number.isFinite(i.measured)) return LOAD_FROM + (LOAD_TO - LOAD_FROM) * Math.max(0, Math.min(1, i.measured));
  return STEP_FLOOR[idx];
}

/** how many of `total` tiles are lit for this progress; never all of them before ready */
export function litCount(progress: number, total: number, ready = false): number {
  if (total <= 0) return 0;
  if (ready) return total;
  const cap = Math.max(0, total - Math.max(1, Math.round(total * HOLD_BACK)));
  return Math.max(0, Math.min(cap, Math.floor(Math.max(0, Math.min(1, progress)) * total)));
}

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}
function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** the order tiles light in: tile indices (row * cols + col), seeded, leaning from the bottom row up */
export function tileOrder(seed: string, cols: number, rows: number): Int32Array {
  const n = cols * rows;
  const rand = mulberry32(xmur3(seed)());
  const key = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    key[i] = rand() * 0.65 + (rows > 1 ? 1 - r / (rows - 1) : 0) * 0.35;
  }
  return Int32Array.from({ length: n }, (_, i) => i).sort((a, b) => key[a] - key[b] || a - b);
}

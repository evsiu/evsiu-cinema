// What the loader does as the real work nears its end. Pure: progress 0..1 (the share of real Prepare steps done, easing
// between them) + a clock -> the shader parameters. Each cue is small; together they say "almost there" without a number:
//   count   more blobs as it fills (the mass builds), then they gather into a few big drops
//   size    grows late so the blobs pull together
//   speed   calm start, ramps hard past ~70%, then settles so the end is a held breath, not a blur
//   colour  the art-aware palette warms up on the way, and everything turns green on Ready
//   done    true at >= 0.995 (the caller holds this ~600 ms, then removes the loader)
import { DEFAULT_PALETTE } from './loaderPalette';

export interface LoaderFrame {
  count: number;
  size: number;
  speed: number;
  colors: string[];
  done: boolean;
  /** 0..1 real progress, or null when unknown (the canvas scene loops calmly) */
  progress: number | null;
  /** run = loading, ready = merge + pop + settle, failed = separate and dim */
  state: 'run' | 'ready' | 'failed';
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

const mix = (a: string, b: string, t: number) => {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const A = p(a), B = p(b);
  return `#${A.map((v, i) => Math.round(v + (B[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
};

export const DONE_COLORS = ['#6fd49a', '#9af0c0', '#d4ffe6', '#ffffff'];
const WARM = ['#ffb02e', '#ff7a59', '#ff4fa3', '#fff1c9'];

/** indeterminate (no progress known): a steady, calm loop — no cues that would imply an end */
export function indeterminateFrame(colors: string[] = DEFAULT_PALETTE): LoaderFrame {
  return { count: 6, size: 0.62, speed: 0.7, colors, done: false, progress: null, state: 'run' };
}

export function loaderFrame(progress: number, colors: string[] = DEFAULT_PALETTE): LoaderFrame {
  const p = clamp01(progress);
  const done = p >= 0.995;
  const warmT = smooth((p - 0.45) / 0.5);
  const merge = smooth((p - 0.85) / 0.14);
  return {
    count: 4 + 6 * p - 4 * merge,
    size: 0.52 + 0.35 * smooth((p - 0.6) / 0.4),
    speed: Math.max(0.15, 0.5 + 1.6 * Math.pow(p, 3) - 0.8 * smooth((p - 0.95) / 0.05)),
    colors: done ? DONE_COLORS : colors.map((c, i) => mix(c, WARM[i % WARM.length]!, warmT * 0.55)),
    done,
    progress: p,
    state: done ? 'ready' : 'run',
  };
}

/** the work failed: the canvas separates the blobs and dims them (kept at the progress it reached) */
export function failedFrame(progress: number | null, colors: string[] = DEFAULT_PALETTE): LoaderFrame {
  return { ...(progress == null ? indeterminateFrame(colors) : loaderFrame(Math.min(progress, 0.99), colors)), done: false, state: 'failed', speed: 0.2 };
}

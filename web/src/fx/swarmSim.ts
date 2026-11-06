// Deterministic simulation of the swarm: feed an input timeline to the engine at a fixed frame rate and collect SwarmParams + balls per frame.
// Used by the unit tests (continuity), the lab's filmstrips and the doc's metrics. Pure; no DOM.
import { IDLE_INPUT, SwarmEngine, type SwarmInput, type SwarmParams } from './swarm';
import { composeBalls, type Ball, type SwarmVariant } from './swarmScenes';

export interface SimFrame {
  t: number;
  P: SwarmParams;
  balls: Ball[];
}

/** `at(t)` returns the input at second t (merged over IDLE_INPUT). */
export function simulate(variant: SwarmVariant, at: (t: number) => Partial<SwarmInput>, seconds: number, fps = 30, o: { low?: boolean; engine?: SwarmEngine } = {}): SimFrame[] {
  const eng = o.engine ?? new SwarmEngine();
  const out: SimFrame[] = [];
  const dt = 1 / fps;
  for (let i = 0; i <= Math.round(seconds * fps); i++) {
    const t = i * dt;
    const P = eng.step(dt, { ...IDLE_INPUT, ...at(t) });
    out.push({ t, P, balls: composeBalls(variant, P, !!o.low) });
  }
  return out;
}

/** a ball smaller than this in either frame is not visible (a droplet being born / dying at radius ~0): its position is not a flicker */
const VISIBLE = 0.012;

/** largest per-frame movement (centre or radius) of any ball between consecutive frames, in canvas units */
export function maxStep(frames: SimFrame[]): { pos: number; r: number; at: number } {
  let pos = 0, r = 0, at = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!.balls, b = frames[i]!.balls;
    for (let k = 0; k < Math.min(a.length, b.length); k++) {
      const seen = Math.min(a[k]!.r, b[k]!.r) >= VISIBLE;
      const dp = !seen ? 0 : Math.max(Math.hypot(b[k]!.x - a[k]!.x, b[k]!.y - a[k]!.y), b[k]!.x2 == null ? 0 : Math.hypot(b[k]!.x2! - a[k]!.x2!, b[k]!.y2! - a[k]!.y2!));
      const dr = Math.abs(b[k]!.r - a[k]!.r);
      if (dp > pos) {
        pos = dp;
        at = i;
      }
      if (dr > r) r = dr;
    }
  }
  return { pos, r, at };
}

/** how far apart two simulations are, per frame (mean distance of the substantial balls (r >= 0.03: small cyclic droplets are skipped, their phase is not what a viewer tracks) + radius difference): a perturbed run against an untouched one */
export function divergence(a: SimFrame[], b: SimFrame[]): number[] {
  const n = Math.min(a.length, b.length);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    const m = Math.min(a[i]!.balls.length, b[i]!.balls.length);
    for (let k = 0; k < m; k++) {
      const p = a[i]!.balls[k]!, q = b[i]!.balls[k]!;
      s += (Math.min(p.r, q.r) >= 0.03 ? Math.hypot(p.x - q.x, p.y - q.y) : 0) + Math.abs(p.r - q.r);
    }
    out.push(s / m);
  }
  return out;
}

/** how tight the swarm is: root-mean-square distance of the balls from their area-weighted centroid (smaller = tighter) */
export function spread(balls: Ball[]): number {
  let w = 0, cx = 0, cy = 0;
  for (const b of balls) {
    if (b.r < 0.001) continue;
    w += b.r * b.r;
    cx += b.x * b.r * b.r;
    cy += b.y * b.r * b.r;
  }
  if (!w) return 0;
  cx /= w;
  cy /= w;
  let s = 0;
  for (const b of balls) if (b.r >= 0.001) s += b.r * b.r * ((b.x - cx) ** 2 + (b.y - cy) ** 2);
  return Math.sqrt(s / w);
}

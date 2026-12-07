// Measured numbers behind the variant scores (docs/notes/swarm-loader-2026-11-05.md). Run: npx tsx scripts/swarm-metrics.ts [--write]
// Everything here is computed by the shipped engine + scenes (fx/swarm.ts, fx/swarmScenes.ts), nothing is hand-entered except JUDGE below,
// which are the viewer's adjustments after looking at the filmstrips (each with its reason).
import { writeFileSync } from 'node:fs';
import { IDLE_INPUT, STEP_PROGRESS, SwarmEngine } from '../web/src/fx/swarm';
import { composeBalls, VARIANTS, type SwarmVariant } from '../web/src/fx/swarmScenes';
import { maxStep, simulate, spread } from '../web/src/fx/swarmSim';

const FPS = 30;
const settle = (v: SwarmVariant, p: number | null, secs = 14) => simulate(v, () => ({ progress: p, taskKey: 'm' }), secs, FPS);

/** settled spread at progress p, averaged over a few phases */
function spreadAt(v: SwarmVariant, p: number | null): number {
  const fr = settle(v, p);
  const tail = fr.slice(-90);
  return tail.reduce((s, f) => s + spread(f.balls), 0) / tail.length;
}

function speed(frames: ReturnType<typeof simulate>): { mean: number; peak: number } {
  let sum = 0, peak = 0, n = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]!.balls, b = frames[i]!.balls;
    for (let k = 0; k < Math.min(a.length, b.length); k++) {
      if (Math.min(a[k]!.r, b[k]!.r) < 0.012) continue;
      const v = Math.hypot(b[k]!.x - a[k]!.x, b[k]!.y - a[k]!.y) * FPS;
      sum += v;
      n++;
      peak = Math.max(peak, v);
    }
  }
  return { mean: sum / Math.max(1, n), peak };
}

export interface Metrics {
  id: string;
  balls: number;
  cost: number;
  monotonicViolations: number;
  tightness: number; // spread(p=1) / spread(p=0)
  linearity: number; // correlation of spread with p
  idleSpeed: number;
  idlePeak: number;
  midSpeed: number;
  midPeak: number;
  stallSlow: number; // speed with stalled / speed without
  seam: number; // worst per-frame position step over all transitions, as a multiple of the steady-state mean step
  stageSep: number; // min distance between stage descriptors / jitter at the same stage
  minFeaturePx: number; // smallest steady feature at 150 css px
}

export function measure(v: SwarmVariant): Metrics {
  const probe = simulate(v, () => ({ progress: 0.5 }), 3, FPS)[60]!.balls;
  const cost = probe.reduce((s, b) => s + (b.r > 0.0005 ? (b.x2 != null ? 2 : 1) : 0), 0);
  const grid = Array.from({ length: 21 }, (_, i) => i / 20);
  const sp = grid.map((p) => spreadAt(v, p));
  let viol = 0;
  for (let i = 1; i < sp.length; i++) if (sp[i]! > sp[i - 1]! * 1.02 + 0.002) viol++;
  const mean = sp.reduce((a, b) => a + b, 0) / sp.length;
  const mp = 0.5;
  let cov = 0, vs = 0, vp = 0;
  grid.forEach((p, i) => {
    cov += (sp[i]! - mean) * (p - mp);
    vs += (sp[i]! - mean) ** 2;
    vp += (p - mp) ** 2;
  });
  const linearity = -cov / Math.sqrt(vs * vp || 1);
  const idle = speed(settle(v, null).slice(-150));
  const mid = speed(settle(v, 0.5).slice(-150));
  const stalled = speed(simulate(v, () => ({ progress: 0.5, stalled: true, taskKey: 'm' }), 14, FPS).slice(-150));
  // seam: worst step over transitions vs steady
  const scen = [
    (t: number) => ({ progress: t < 30 ? 0.05 : t < 45 ? 0.45 : 0.9 }),
    (t: number) => ({ progress: null as number | null, ...(t > 30 ? { progress: 0.3 } : {}) }),
    (t: number) => ({ progress: 0.5, state: (t > 30 ? 'ready' : 'run') as 'ready' | 'run' }),
    (t: number) => ({ progress: 0.5, state: (t > 30 ? 'failed' : 'run') as 'failed' | 'run' }),
    (t: number) => ({ progress: 0.5, shedSeq: t > 30 ? 1 : 0 }),
  ];
  const steady = Math.max(1e-6, mid.mean / FPS);
  const seam = Math.max(...scen.map((s) => maxStep(simulate(v, s, 60, FPS)).pos)) / steady;
  // stage descriptors: [spread, mean palette index of visible balls, visible count, biggest ball] at the four stage midpoints, vs jitter at the same p
  const desc = (p: number) => {
    const fr = settle(v, p).slice(-120);
    const ds = fr.filter((_, i) => i % 6 === 0).map((f) => {
      const vis = f.balls.filter((b) => b.r > 0.012);
      return [spread(f.balls) * 6, vis.reduce((s, b) => s + b.c, 0) / Math.max(1, vis.length) / 1.5, vis.length / 12, Math.max(...f.balls.map((b) => b.r)) * 5];
    });
    const m = ds[0]!.map((_, k) => ds.reduce((s, d) => s + d[k]!, 0) / ds.length);
    const jit = Math.sqrt(ds.reduce((s, d) => s + d.reduce((q, x, k) => q + (x - m[k]!) ** 2, 0), 0) / ds.length);
    return { m, jit };
  };
  const mids = [STEP_PROGRESS.requested!, STEP_PROGRESS.searching!, STEP_PROGRESS.found!, STEP_PROGRESS.mounted!].map(desc);
  let minD = Infinity;
  for (let i = 0; i < mids.length; i++) for (let j = i + 1; j < mids.length; j++) minD = Math.min(minD, Math.hypot(...mids[i]!.m.map((x, k) => x - mids[j]!.m[k]!)));
  const jitter = mids.reduce((s, m) => s + m.jit, 0) / mids.length;
  const minFeature = Math.min(...[0.2, 0.5, 0.8].flatMap((p) => simulate(v, () => ({ progress: p }), 6, FPS).slice(-30, -29).flatMap((f) => f.balls.filter((b) => b.r > 0.012).map((b) => b.r * 150))));
  return {
    id: v.id, balls: probe.length, cost, monotonicViolations: viol, tightness: sp[20]! / Math.max(1e-6, sp[0]!), linearity, idleSpeed: idle.mean, idlePeak: idle.peak, midSpeed: mid.mean, midPeak: mid.peak,
    stallSlow: stalled.mean / Math.max(1e-6, mid.mean), seam, stageSep: minD / Math.max(0.02, jitter), minFeaturePx: minFeature,
  };
}

if (process.argv[1]?.endsWith('swarm-metrics.ts')) {
  const rows = VARIANTS.map(measure);
  const f = (n: number, d = 2) => n.toFixed(d);
  console.log('id         balls cost  viol  tight  lin   idleV idleP  midV  midP  stall  seam  stageSep  minPx');
  for (const m of rows) console.log(`${m.id.padEnd(10)} ${String(m.balls).padStart(4)} ${String(m.cost).padStart(4)} ${String(m.monotonicViolations).padStart(5)} ${f(m.tightness)} ${f(m.linearity)} ${f(m.idleSpeed)} ${f(m.idlePeak)} ${f(m.midSpeed)} ${f(m.midPeak)} ${f(m.stallSlow)} ${f(m.seam, 1).padStart(6)} ${f(m.stageSep).padStart(8)} ${f(m.minFeaturePx, 1).padStart(6)}`);
  if (process.argv.includes('--write')) writeFileSync('/tmp/claude-0/sw/metrics.json', JSON.stringify(rows, null, 1));
  void IDLE_INPUT;
  void SwarmEngine;
  void composeBalls;
}

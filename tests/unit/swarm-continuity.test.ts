// FLICKER REGRESSION. The loader flickered "before changing shapes or colours". Root cause (docs/notes/swarm-loader-2026-11-05.md): scenes were
// functions of (clock, progress), e.g. angle = t * w(p), so any change of progress teleported the blobs by t * dw; the palette was swapped
// when the art arrived; `lowCost` / `size` re-ran the canvas effect (blank frame, clock restarted). These tests pin the fix as pure
// maths: for every variant, every transition (unknown -> known, each step change, art colour arrival, ready, failed, stalled, retry,
// a task change) must be Lipschitz-continuous: nothing moves, resizes or recolours by more than a small bound in ONE frame, and a
// perturbed run never diverges from the unperturbed one faster than the bound.
import { describe, expect, it } from 'vitest';
import { IDLE_INPUT, SwarmEngine, hexToRgb, type SwarmInput } from '../../web/src/fx/swarm';
import { divergence, maxStep, simulate } from '../../web/src/fx/swarmSim';
import { VARIANTS, composeBalls } from '../../web/src/fx/swarmScenes';

const FPS = 30;
/** per-frame bounds (canvas units; the canvas is 1.0 wide, the swarm about 0.7). A teleport is 0.1 .. 1.0. */
const POS_STEP = 0.075;
const RAD_STEP = 0.02;
const DIVERGE_STEP = 0.012;

const ART = ['#ff6b2c', '#ffb02e', '#ff4fa3', '#fff1c9'];
type Scenario = [string, (t: number) => Partial<SwarmInput>];
const scenarios: Scenario[] = [
  ['unknown -> known progress at t = 60 s', (t) => (t < 60 ? {} : { progress: 0.2 })],
  ['every Prepare step in turn (requested .05 .. library .9)', (t) => ({ progress: t < 20 ? 0.05 : t < 40 ? 0.2 : t < 60 ? 0.45 : t < 80 ? 0.78 : 0.9 })],
  ['a big late step change (0.1 -> 0.9)', (t) => ({ progress: t < 70 ? 0.1 : 0.9 })],
  ['art colours arrive (blue -> orange palette)', (t) => ({ progress: 0.4, palette: t < 30 ? ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'] : ART })],
  ['ready', (t) => ({ progress: t < 40 ? 0.9 : 1, state: t < 40 ? 'run' : 'ready' })],
  ['failed', (t) => ({ progress: 0.5, state: t < 40 ? 'run' : 'failed' })],
  ['stalled and recovered', (t) => ({ progress: 0.5, stalled: t > 30 && t < 60 })],
  ['retry (droplets shed)', (t) => ({ progress: 0.5, shedSeq: t < 40 ? 0 : 1 })],
  ['reduced motion switched on and off', (t) => ({ progress: 0.5, motion: t > 30 && t < 50 ? 'still' : 'full' })],
  ['progress goes known -> unknown (a new, indeterminate wait)', (t) => (t < 40 ? { progress: 0.6 } : { progress: null })],
];

describe('swarm continuity (no flicker)', () => {
  for (const v of VARIANTS) {
    describe(v.id, () => {
      for (const [name, at] of scenarios) {
        it(`${name}: nothing jumps in one frame`, () => {
          const frames = simulate(v, at, 100, FPS);
          const m = maxStep(frames);
          expect(m.pos, `position step at frame ${m.at}`).toBeLessThan(POS_STEP);
          expect(m.r, 'radius step').toBeLessThan(RAD_STEP);
        });
      }
      it('a perturbation (step change at t = 60 s) bends the motion, it does not teleport it', () => {
        const base = simulate(v, () => ({ progress: 0.2 }), 90, FPS);
        const pert = simulate(v, (t) => ({ progress: t < 60 ? 0.2 : 0.5 }), 90, FPS);
        const d = divergence(base, pert);
        let worst = 0;
        for (let i = 1; i < d.length; i++) worst = Math.max(worst, Math.abs(d[i]! - d[i - 1]!));
        expect(worst).toBeLessThan(DIVERGE_STEP);
      });
    });
  }

  it('colours glide: an art palette swap never changes any channel by more than 20 per frame (of 255)', () => {
    const eng = new SwarmEngine();
    let prev: number[] | null = null;
    let worst = 0;
    for (let i = 0; i < 300; i++) {
      const P = eng.step(1 / FPS, { ...IDLE_INPUT, progress: 0.3, palette: i < 100 ? ['#6aa7ff', '#7bdcff', '#a98bff', '#d6e2ff'] : ART });
      const flat = P.colors.flat();
      if (prev) for (let k = 0; k < flat.length; k++) worst = Math.max(worst, Math.abs(flat[k]! - prev[k]!));
      prev = flat;
    }
    expect(worst).toBeLessThan(20);
  });

  it('a palette that is cached at the first frame is used at once (no glide from blue)', () => {
    const eng = new SwarmEngine();
    const P = eng.step(1 / FPS, { ...IDLE_INPUT, palette: ART });
    const want = hexToRgb(ART[0]!);
    expect(Math.abs(P.colors[0]![0] - want[0])).toBeLessThan(3);
  });

  it('shown progress never goes backwards while the task is the same, whatever the input does', () => {
    const eng = new SwarmEngine();
    let last = 0;
    const inputs = [0.1, 0.5, 0.3, 0.45, 0.2, 0.7, 0.4, null, 0.6];
    for (let i = 0; i < 900; i++) {
      const P = eng.step(1 / FPS, { ...IDLE_INPUT, taskKey: 'a', progress: inputs[Math.floor(i / 100)] ?? 0.6 });
      expect(P.p).toBeGreaterThanOrEqual(last - 1e-9);
      last = P.p;
    }
  });

  it('a different task may start over, and it glides there (rate limited)', () => {
    const eng = new SwarmEngine();
    let prev = 0;
    for (let i = 0; i < 600; i++) prev = eng.step(1 / FPS, { ...IDLE_INPUT, taskKey: 'a', progress: 0.9 }).p;
    let worst = 0;
    for (let i = 0; i < 400; i++) {
      const P = eng.step(1 / FPS, { ...IDLE_INPUT, taskKey: 'b', progress: 0.05 });
      worst = Math.max(worst, Math.abs(P.p - prev));
      prev = P.p;
    }
    expect(prev).toBeLessThan(0.2);
    expect(worst).toBeLessThan((0.25 / FPS) * 1.02);
  });

  it('hand-off: an engine restored from a snapshot continues the same motion', () => {
    const a = new SwarmEngine();
    for (let i = 0; i < 200; i++) a.step(1 / FPS, { ...IDLE_INPUT, progress: 0.4 });
    const b = new SwarmEngine(a.snapshot());
    const pa = a.step(1 / FPS, { ...IDLE_INPUT, progress: 0.4 });
    const pb = b.step(1 / FPS, { ...IDLE_INPUT, progress: 0.4 });
    expect(pb.a).toBeCloseTo(pa.a, 9);
    expect(pb.p).toBeCloseTo(pa.p, 9);
  });

  it('a hitch (a 3 s frame gap, e.g. a hidden tab) advances the swarm by one capped step, not by the gap', () => {
    const eng = new SwarmEngine();
    const p0 = eng.step(1 / FPS, { ...IDLE_INPUT, progress: 0.4 });
    const p1 = eng.step(3, { ...IDLE_INPUT, progress: 0.4 });
    expect(Math.abs(p1.a - p0.a)).toBeLessThan(0.4);
  });

  it('REGRESSION PROOF: the old formulation (angle = t * w(p)) fails these bounds, so the tests above can catch it', () => {
    // the removed scene: orbit angle t * (1.1 + 2.6 q^2), progress eased at 3.5/s, step 0.2 -> 0.45 at t = 60 s
    let shown = 0.2;
    let prev: [number, number] | null = null;
    let worst = 0;
    for (let i = 0; i < 100 * FPS; i++) {
      const t = i / FPS;
      const target = t < 60 ? 0.2 : 0.45;
      shown += (target - shown) * Math.min(1, (1 / FPS) * 3.5);
      const a = t * (1.1 + 2.6 * shown * shown);
      const rho = 0.3 + (0.05 - 0.3) * (shown * shown * (3 - 2 * shown));
      const pos: [number, number] = [Math.cos(a) * rho, Math.sin(a) * rho];
      if (prev) worst = Math.max(worst, Math.hypot(pos[0] - prev[0], pos[1] - prev[1]));
      prev = pos;
    }
    expect(worst).toBeGreaterThan(POS_STEP);
  });

  it('composeBalls keeps the ball count fixed through every transition (no ball appears or vanishes: no pop)', () => {
    for (const v of VARIANTS) {
      const counts = new Set<number>();
      for (const f of simulate(v, (t) => ({ progress: t < 5 ? null : Math.min(1, (t - 5) / 20), state: t > 30 ? 'ready' : 'run', shedSeq: t > 12 ? 1 : 0, stalled: t > 18 && t < 24 }), 40, FPS)) counts.add(f.balls.length);
      expect(counts.size, v.id).toBe(1);
    }
    void composeBalls;
  });
});

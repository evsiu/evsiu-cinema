// Opt-in swarm fx (web/src/fx/swarmFx.ts): defaults are untouched, and every fx output is continuous in time (no pop when errors, stage colour,
// finish effects or the livelier gradient turn on, off or on again).
import { describe, expect, it } from 'vitest';
import { IDLE_INPUT, SwarmEngine, type SwarmInput } from '../../web/src/fx/swarm';
import { composeBallsFx, FORMS, SwarmEngineFx, type ErrKind, type ErrStyle, type SwarmInputFx } from '../../web/src/fx/swarmFx';
import '../../web/src/fx/swarmForms';
import { composeBalls, MAX_BALLS, VARIANTS } from '../../web/src/fx/swarmScenes';

const FPS = 30;
const POS_STEP = 0.075;
const RAD_STEP = 0.02;
const SPIKE_STEP = 0.22; // of a 0..1 amount, per frame at 30 fps
const COLOR_STEP = 22; // of 255
const run = (at: (t: number) => Partial<SwarmInputFx>, seconds: number, vid = 'tight') => {
  const v = VARIANTS.find((x) => x.id === vid)!;
  const eng = new SwarmEngineFx();
  const out: { P: ReturnType<SwarmEngineFx['step']>; balls: ReturnType<typeof composeBallsFx> }[] = [];
  for (let i = 0; i <= seconds * FPS; i++) {
    const P = eng.step(1 / FPS, { ...IDLE_INPUT, progress: 0.5, ...at(i / FPS) } as SwarmInputFx);
    out.push({ P, balls: composeBallsFx(v, P) });
  }
  return out;
};
const worst = (f: ReturnType<typeof run>) => {
  let pos = 0, rad = 0, spike = 0, col = 0, alpha = 0;
  for (let i = 1; i < f.length; i++) {
    const a = f[i - 1]!, b = f[i]!;
    expect(b.balls.length).toBe(MAX_BALLS);
    for (let k = 0; k < b.balls.length; k++) {
      const p = a.balls[k]!, q = b.balls[k]!;
      if (Math.min(p.r, q.r) >= 0.012) {
        pos = Math.max(pos, Math.hypot(q.x - p.x, q.y - p.y));
        if (q.x2 != null && p.x2 != null) pos = Math.max(pos, Math.hypot(q.x2 - p.x2, q.y2! - p.y2!));
      }
      rad = Math.max(rad, Math.abs(q.r - p.r));
    }
    spike = Math.max(spike, Math.abs(b.P.spike - a.P.spike), Math.abs(b.P.ring - a.P.ring), Math.abs(b.P.live - a.P.live));
    alpha = Math.max(alpha, Math.abs(b.P.alpha * b.P.fxAlpha - a.P.alpha * a.P.fxAlpha));
    for (let c = 0; c < 4; c++) for (let j = 0; j < 3; j++) col = Math.max(col, Math.abs(b.P.colors[c]![j]! - a.P.colors[c]![j]!));
  }
  return { pos, rad, spike, col, alpha };
};

describe('swarm fx: defaults untouched', () => {
  it('SwarmEngineFx with no fx input gives the base engine output, and 12 scene balls come back unchanged', () => {
    const a = new SwarmEngine(), b = new SwarmEngineFx();
    for (let i = 0; i < 400; i++) {
      const inp: SwarmInput = { ...IDLE_INPUT, progress: i < 100 ? null : Math.min(1, i / 400), state: i > 350 ? 'ready' : 'run' };
      const P = a.step(1 / FPS, inp), Q = b.step(1 / FPS, inp);
      expect(Q.colors).toEqual(P.colors);
      expect(Q.p).toBe(P.p);
      expect(Q.done).toBe(P.done);
      expect(Q.alpha).toBe(P.alpha);
      const base = composeBalls(VARIANTS[0]!, P);
      const fx = composeBallsFx(VARIANTS[0]!, Q).slice(0, base.length);
      expect(fx).toEqual(base);
      expect(Q.spike).toBe(0);
    }
  });
});

describe('swarm fx: continuity', () => {
  const kinds: ErrKind[] = ['source', 'nofound', 'offline', 'disk', 'timeout', 'cancelled', 'fatal'];
  for (const k of kinds) {
    it(`error ${k}: on, off, on never jumps`, () => {
      const w = worst(run((t) => ({ err: (t > 20 && t < 40) || t > 60 ? 1 : 0, errKind: k }), 90));
      expect(w.pos).toBeLessThan(POS_STEP);
      expect(w.rad).toBeLessThan(RAD_STEP);
      expect(w.spike).toBeLessThan(SPIKE_STEP);
      expect(w.col).toBeLessThan(COLOR_STEP);
    });
  }
  it('a kind switch while the error stays on glides', () => {
    const w = worst(run((t) => ({ err: 1, errKind: t < 30 ? 'source' : 'offline' }), 60));
    expect(w.pos).toBeLessThan(POS_STEP);
    expect(w.col).toBeLessThan(COLOR_STEP);
    expect(w.spike).toBeLessThan(SPIKE_STEP);
  });
  it('transient flashes, including ten in quick succession, never jump', () => {
    const w = worst(run((t) => ({ errSeq: t < 20 ? 0 : 1 + Math.floor((t - 20) / 0.7) }), 40));
    expect(w.pos).toBeLessThan(POS_STEP);
    expect(w.spike).toBeLessThan(SPIKE_STEP);
    expect(w.col).toBeLessThan(COLOR_STEP);
  });
  it('a flash does not slow or move the orbit (phase advances as without it)', () => {
    const a = run(() => ({}), 20), b = run((t) => ({ errSeq: t > 5 ? 1 : 0 }), 20);
    expect(b[b.length - 1]!.P.a).toBeCloseTo(a[a.length - 1]!.P.a, 6);
    expect(b[b.length - 1]!.P.p).toBeCloseTo(a[a.length - 1]!.P.p, 6);
  });
  it('reduced motion: no spikes, an outline ring instead, still continuous', () => {
    const f = run((t) => ({ err: t > 5 ? 1 : 0, errKind: 'source', motion: 'still' }), 30);
    expect(Math.max(...f.map((x) => x.P.spike))).toBeLessThan(1e-6);
    expect(f[f.length - 1]!.P.ring).toBeGreaterThan(0.9);
    const w = worst(f);
    expect(w.spike).toBeLessThan(SPIKE_STEP);
  });
  const styles: ErrStyle[] = ['crown', 'hedgehog', 'horns', 'poles', 'wave', 'horn', 'tremble', 'pulse'];
  for (const st of styles) {
    it(`collective style ${st}: error on, off, on never jumps; gather keeps the orbit phase`, () => {
      const f = run((t) => ({ err: (t > 20 && t < 40) || t > 60 ? 1 : 0, errKind: 'source', errStyle: st, errDir: t * 0.1 }), 90);
      const w = worst(f);
      expect(w.pos).toBeLessThan(POS_STEP);
      expect(w.rad).toBeLessThan(RAD_STEP);
      expect(w.spike).toBeLessThan(SPIKE_STEP);
      expect(w.col).toBeLessThan(COLOR_STEP);
      const g = run(() => ({}), 90);
      expect(f[f.length - 1]!.P.a).toBeCloseTo(g[g.length - 1]!.P.a, 6);
    });
  }
  it('a style switch while the error stays on glides', () => {
    const w = worst(run((t) => ({ err: 1, errKind: 'source', errStyle: (t < 20 ? 'crown' : t < 40 ? 'horn' : 'tremble') as ErrStyle }), 60));
    expect(w.pos).toBeLessThan(POS_STEP);
    expect(w.spike).toBeLessThan(SPIKE_STEP);
  });
  it('spikes are one collective body: the blobs gather while the error is on', () => {
    const f = run((t) => ({ err: t > 5 ? 1 : 0, errKind: 'source' }), 20);
    const spread = (b: { x: number; y: number; r: number }[]) => Math.max(...b.filter((x) => x.r > 0.01).map((x) => Math.hypot(x.x, x.y)));
    expect(spread(f[f.length - 1]!.balls)).toBeLessThan(spread(f[0]!.balls));
  });
  for (const id of Object.keys(FORMS).filter((k) => k.startsWith('g:'))) {
    it(`glyph ${id}: flows in, out and in again without a jump; the orbit phase never goes back`, () => {
      const f = run((t) => ({ glyph: (t > 10 && t < 25) || t > 40 ? id : '' }), 60);
      const w = worst(f);
      expect(w.pos, 'position').toBeLessThan(POS_STEP);
      expect(w.rad, 'radius').toBeLessThan(RAD_STEP);
      for (let i = 1; i < f.length; i++) expect(f[i]!.P.a).toBeGreaterThanOrEqual(f[i - 1]!.P.a);
    });
  }
  it('summon and dismiss (appear, collapse or spread) never jump and the player glyph pace is fast', () => {
    for (const spread of [1.5, 0]) {
      const f = run((t) => ({ glyph: t > 3 && t < 9 ? 'g:play' : '', glyphTau: 0.5, appear: t > 3 && t < 9 ? 1 : 0, appearSpread: spread }), 14);
      const w = worst(f);
      expect(w.pos, 'position').toBeLessThan(POS_STEP * 2);
      expect(w.rad, 'radius').toBeLessThan(RAD_STEP * 2.5);
    }
    const g = run((t) => ({ glyph: t > 1 ? 'g:pause' : '', glyphTau: 0.5 }), 4);
    const at = g.findIndex((x) => x.P.gl > 0.5);
    expect(at).toBeGreaterThan(0);
    expect(at / FPS - 1).toBeLessThan(0.5);
  });
  it('switching glyphs while one is shown glides out first, then in', () => {
    const w = worst(run((t) => ({ glyph: t < 15 ? 'g:exclaim' : t < 30 ? 'g:404' : 'g:pause' }), 45));
    expect(w.pos).toBeLessThan(POS_STEP);
    expect(w.rad).toBeLessThan(RAD_STEP);
  });
  for (const mode of ['fixed', 'hybrid'] as const) {
    it(`stage colour ${mode}: every step glides`, () => {
      const w = worst(run((t) => ({ stageColor: mode, progress: t < 10 ? 0.05 : t < 20 ? 0.2 : t < 30 ? 0.45 : t < 40 ? 0.78 : 0.95, palette: t < 25 ? IDLE_INPUT.palette : ['#ff6b2c', '#ffb02e', '#ff4fa3', '#fff1c9'] }), 60));
      expect(w.col).toBeLessThan(COLOR_STEP);
      expect(w.pos).toBeLessThan(POS_STEP);
    });
  }
  it('lively gradient on and off glides', () => {
    const w = worst(run((t) => ({ lively: t > 10 && t < 30 ? 1 : 0 }), 50));
    expect(w.spike).toBeLessThan(0.1);
  });
  for (const id of Object.keys(FORMS)) {
    it(`finish ${id}: ready, shape, hand-off never jumps and ends`, () => {
      const f = run((t) => ({ finish: id, state: t > 10 ? 'ready' : 'run', progress: t > 10 ? 1 : 0.9 }), 25);
      const w = worst(f);
      expect(w.pos, 'position').toBeLessThan(POS_STEP);
      expect(w.rad, 'radius').toBeLessThan(RAD_STEP * 1.5);
      expect(w.alpha, 'alpha').toBeLessThan(0.1);
      expect(f[f.length - 1]!.P.done).toBe(true);
    });
  }
});

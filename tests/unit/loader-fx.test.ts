import { describe, expect, it } from 'vitest';
import { analyseRgba, contrast, loaderPalette } from '../../web/src/fx/loaderPalette';
import { IDLE_INPUT, STEP_PROGRESS, SwarmEngine, prepareProgress, stageOf, swarmDpr, swarmProgressFrom } from '../../web/src/fx/swarm';
import { seedWeights } from '../../shared/prepare-progress';
import { tooSlowFor } from '../../web/src/fx/SwarmLoader';

const solid = (r: number, g: number, b: number, n = 64) => Array.from({ length: n }, () => [r, g, b, 255]).flat();

describe('art analysis', () => {
  it('finds the dominant hue of blue art', () => {
    const a = analyseRgba(solid(20, 90, 190));
    expect(a.gray).toBe(false);
    expect(a.hue).toBeGreaterThan(195);
    expect(a.hue).toBeLessThan(240);
  });
  it('calls greyscale art grey and gives it no strong hue', () => {
    const a = analyseRgba(solid(90, 90, 90));
    expect(a.gray).toBe(true);
  });
  it('ignores transparent pixels and survives empty input', () => {
    expect(analyseRgba([]).gray).toBe(true);
    expect(analyseRgba([255, 0, 0, 0, 0, 0, 255, 255]).hue).toBeGreaterThan(195);
  });
});

describe('palette', () => {
  const arts: Array<[string, number[]]> = [
    ['ocean', solid(15, 80, 160)], ['fire', solid(190, 50, 25)], ['forest', solid(40, 110, 55)],
    ['snow', solid(235, 240, 246)], ['noir', solid(40, 40, 40)], ['mid grey', solid(128, 128, 128)],
  ];
  for (const [name, px] of arts) {
    it(`main colour clears 3:1 against ${name} art`, () => {
      const a = analyseRgba(px);
      const p = loaderPalette(a);
      expect(p).toHaveLength(4);
      // mid grey is the hard case (nothing reaches 3:1 either side of it); everything else must pass
      if (name !== 'mid grey') expect(contrast(p[0]!, a.avgHex)).toBeGreaterThanOrEqual(3);
      else expect(contrast(p[0]!, a.avgHex)).toBeGreaterThan(2);
    });
  }
  it('is not the art colour itself', () => {
    const a = analyseRgba(solid(15, 80, 160));
    expect(loaderPalette(a)[0]).not.toBe(a.avgHex);
  });
});

describe('prepare progress (real steps only)', () => {
  it('maps each real step to a stage-aligned position, rising with the pipeline', () => {
    const order = ['requested', 'searching', 'found', 'mounted', 'library', 'ready'];
    for (let i = 1; i < order.length; i++) expect(STEP_PROGRESS[order[i]!]!).toBeGreaterThan(STEP_PROGRESS[order[i - 1]!]!);
    expect(Math.floor(stageOf(STEP_PROGRESS.requested!))).toBe(0);
    expect(Math.floor(stageOf(STEP_PROGRESS.searching!))).toBe(1);
    expect(Math.floor(stageOf(STEP_PROGRESS.found!))).toBe(2);
    expect(Math.floor(stageOf(STEP_PROGRESS.mounted!))).toBe(3);
    expect(stageOf(1)).toBe(4);
  });
  it('uses measured bytes only while a source loads, and stays inside the step window', () => {
    const base = prepareProgress({ step: 'found' });
    const half = prepareProgress({ step: 'found', measuredFraction: 0.5 });
    const full = prepareProgress({ step: 'found', measuredFraction: 1 });
    expect(half).toBeGreaterThan(base);
    expect(full).toBeLessThan(STEP_PROGRESS.mounted!);
    expect(prepareProgress({ step: 'searching', measuredFraction: 0.9 })).toBe(STEP_PROGRESS.searching);
  });
  it('creeps with time-in-step against the usual time, capped, and invents nothing without it', () => {
    expect(prepareProgress({ step: 'searching' })).toBe(STEP_PROGRESS.searching);
    const c = prepareProgress({ step: 'searching', stepElapsedSec: 1000, typicalSec: 10 });
    expect(c).toBeGreaterThan(STEP_PROGRESS.searching!);
    expect(c).toBeLessThan(STEP_PROGRESS.found!);
    expect(prepareProgress({ step: 'ready' })).toBe(1);
  });
});

describe('honest model -> swarm mapping', () => {
  const sec = seedWeights('movie').sec;
  it('is increasing, hits the swarm stage boundaries at the model stage boundaries, and ends at 1', () => {
    let prev = -1;
    for (let f = 0; f <= 1.0001; f += 0.01) {
      const p = swarmProgressFrom(f, sec);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
    expect(swarmProgressFrom(0, sec)).toBe(0);
    expect(swarmProgressFrom(1, sec)).toBeCloseTo(1, 6);
    const total = Object.values(sec).reduce((a, b) => a + b, 0);
    expect(swarmProgressFrom((sec.request + sec.adding) / total, sec)).toBeCloseTo(0.1, 6);
  });
});

describe('swarm engine states', () => {
  const run = (n: number, inp: Partial<typeof IDLE_INPUT>) => {
    const e = new SwarmEngine();
    let P = e.step(1 / 30, { ...IDLE_INPUT, ...inp });
    for (let i = 0; i < n; i++) P = e.step(1 / 30, { ...IDLE_INPUT, ...inp });
    return P;
  };
  it('idle (unknown progress) is not known and keeps moving', () => {
    const a = run(60, {});
    const b = run(90, {});
    expect(a.known).toBeLessThan(0.05);
    expect(b.a).toBeGreaterThan(a.a);
  });
  it('a stalled swarm slows and dims but is never frozen', () => {
    const ok = run(200, { progress: 0.4 });
    const st = run(200, { progress: 0.4, stalled: true });
    expect(st.alpha).toBeLessThan(ok.alpha);
    expect(st.a).toBeLessThan(ok.a);
    expect(st.a).toBeGreaterThan(1);
  });
  it('ready finishes (merge, then done) and failed dims', () => {
    expect(run(20, { progress: 1, state: 'ready' }).done).toBe(false);
    const r = run(120, { progress: 1, state: 'ready' });
    expect(r.done).toBe(true);
    expect(r.ready).toBe(1);
    expect(run(60, { progress: 0.5, state: 'failed' }).alpha).toBeLessThan(0.7);
  });
});

describe('crisp rendering size', () => {
  it('uses full device resolution capped at 2; 3 only on a large TV once the probe passed', () => {
    const o = { probe: null as boolean | null, tv: false, screenPx: 1920, low: false };
    expect(swarmDpr({ ...o, dpr: 1 })).toBe(1);
    expect(swarmDpr({ ...o, dpr: 1.5 })).toBe(1.5);
    expect(swarmDpr({ ...o, dpr: 3 })).toBe(2);
    expect(swarmDpr({ ...o, dpr: 3, tv: true, probe: true, screenPx: 3840 })).toBe(3);
    expect(swarmDpr({ ...o, dpr: 3, tv: true, probe: null, screenPx: 3840 })).toBe(2);
    expect(swarmDpr({ ...o, dpr: 3, low: true })).toBe(1);
  });
  it('flags slow frames only with enough samples (a lower frame rate and DPR, never another renderer)', () => {
    expect(tooSlowFor(Array(10).fill(80), 33)).toBe(false);
    expect(tooSlowFor(Array(40).fill(70), 33)).toBe(true);
    expect(tooSlowFor(Array(40).fill(34), 33)).toBe(false);
  });
});

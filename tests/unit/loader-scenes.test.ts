import { describe, expect, it } from 'vitest';
import { STEP_PROGRESS } from '../../web/src/fx/swarm';
import { hexRgbForTest, rasterField } from './swarm-helpers';
import { MAX_BALLS, VARIANTS, composeBalls } from '../../web/src/fx/swarmScenes';
import { simulate, spread } from '../../web/src/fx/swarmSim';

const FPS = 30;
const settled = (id: string, inp: Parameters<typeof simulate>[1], secs = 12) => simulate(VARIANTS.find((v) => v.id === id)!, inp, secs, FPS);

describe('swarm variants', () => {
  it('has at least 12 variants with unique ids', () => {
    expect(VARIANTS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(VARIANTS.map((v) => v.id)).size).toBe(VARIANTS.length);
  });

  for (const v of VARIANTS) {
    describe(v.id, () => {
      it('never exceeds the shader ball budget (cost on a Fire TV) at full or low cost', () => {
        for (const low of [false, true]) for (const p of [null, 0, 0.5, 1]) expect(simulate(v, () => ({ progress: p }), 2, FPS, { low }).at(-1)!.balls.length).toBeLessThanOrEqual(MAX_BALLS);
      });
      it('is always moving, even at 0% and with progress unknown', () => {
        for (const p of [null, 0]) {
          const f = settled(v.id, () => ({ progress: p }), 10);
          const a = f.at(-30)!.balls, b = f.at(-1)!.balls;
          const moved = a.reduce((s, x, i) => s + Math.hypot(x.x - b[i]!.x, x.y - b[i]!.y) + Math.abs(x.r - b[i]!.r), 0);
          expect(moved, `progress ${p}`).toBeGreaterThan(0.05);
        }
      });
      it('tightens monotonically with progress (never loosens as the work advances)', () => {
        let prev = Infinity;
        for (const p of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
          const fr = settled(v.id, () => ({ progress: p, taskKey: 'm' })).slice(-90);
          const s = fr.reduce((a, f) => a + spread(f.balls), 0) / fr.length;
          expect(s, `p=${p}`).toBeLessThanOrEqual(prev * 1.03 + 0.003);
          prev = s;
        }
      });
      it('keeps every visible pixel inside the canvas (nothing is cut off) through its states', () => {
        const F = 72;
        const cols = hexRgbForTest();
        for (const st of [{ progress: null }, { progress: 0.3 }, { progress: 0.9 }, { progress: 1, state: 'ready' as const }, { progress: 0.5, state: 'failed' as const }, { progress: 0.5, shedSeq: 1 }]) {
          const frames = simulate(v, (t) => ({ ...st, shedSeq: (st as { shedSeq?: number }).shedSeq && t > 5 ? 1 : 0 }), 9, FPS);
          for (const f of [frames[150]!, frames[190]!, frames[270]!]) {
            const d = rasterField(composeBalls(v, f.P), cols, F);
            let far = 0;
            for (let y = 0; y < F; y++) for (let x = 0; x < F; x++) if (d[(y * F + x) * 4 + 3]! > 20) far = Math.max(far, Math.max(Math.abs(x + 0.5 - F / 2), Math.abs(y + 0.5 - F / 2)) / (F / 2));
            expect(far, JSON.stringify(st)).toBeLessThan(0.99);
          }
        }
      });
      it('draws something visible in every state', () => {
        const F = 48;
        for (const inp of [{ progress: null }, { progress: 1, state: 'ready' as const }, { progress: 0.5, state: 'failed' as const }, { progress: 0.5, stalled: true }]) {
          const f = settled(v.id, () => inp, 10).at(-1)!;
          const d = rasterField(composeBalls(v, f.P), hexRgbForTest(), F);
          let mass = 0;
          for (let i = 3; i < d.length; i += 4) mass += d[i]! / 255;
          expect(mass).toBeGreaterThan(30);
        }
      });
    });
  }

  it('the Prepare anchors are distinguishable in the stage-structured variants', () => {
    for (const id of ['stages', 'shells']) {
      const s = [STEP_PROGRESS.requested!, STEP_PROGRESS.searching!, STEP_PROGRESS.found!, STEP_PROGRESS.mounted!].map((p) => {
        const fr = settled(id, () => ({ progress: p, taskKey: 'm' })).slice(-60);
        return fr.reduce((a, f) => a + spread(f.balls), 0) / fr.length;
      });
      for (let i = 1; i < s.length; i++) expect(s[i]!, id).toBeLessThan(s[i - 1]! - 0.004);
    }
  });
});

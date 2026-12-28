import { describe, expect, it } from 'vitest';
import { DEFAULT_PALETTE, SwarmEngine, type SwarmInput } from '../../web/src/fx/swarm';
import { composeBalls, TIGHT, type Ball } from '../../web/src/fx/swarmScenes';
import { composeBallsFx, FORMS, SwarmEngineFx, type FxInput } from '../../web/src/fx/swarmFx';
import { rasterField } from '../../web/src/fx/swarmRender';
import { coverage, MAX_FLOATS } from '../../web/src/fx/swarmTiles';

const PX = 200;
const V = new Float32Array(MAX_FLOATS);
const input = (over: Partial<SwarmInput & FxInput> = {}): SwarmInput & FxInput => ({ progress: null, state: 'run', stalled: false, palette: DEFAULT_PALETTE, shedSeq: 0, taskKey: '', motion: 'full', ...over });

/** the pixels the triangles cover (they come as upright rectangles, six corners each), and how often any pixel is covered */
function drawn(n: number): { on: Uint8Array; share: number; most: number } {
  const on = new Uint8Array(PX * PX);
  let most = 0;
  for (let k = 0; k < n; k += 6) {
    const xs = [0, 1, 2, 3, 4, 5].map((i) => V[(k + i) * 2]! / 2 + 0.5), ys = [0, 1, 2, 3, 4, 5].map((i) => 0.5 - V[(k + i) * 2 + 1]! / 2);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    for (let y = Math.ceil(y0 * PX - 0.5 - 1e-4); y < y1 * PX - 0.5 - 1e-4; y++) for (let x = Math.ceil(x0 * PX - 0.5 - 1e-4); x < x1 * PX - 0.5 - 1e-4; x++) most = Math.max(most, ++on[y * PX + x]!);
  }
  return { on, share: on.reduce((a, b) => a + (b ? 1 : 0), 0) / (PX * PX), most };
}
function check(balls: Ball[]): number {
  const n = coverage(balls, PX, false, V);
  expect(n * 2).toBeLessThanOrEqual(MAX_FLOATS);
  const { on, share, most } = drawn(n);
  expect(most).toBeLessThanOrEqual(1); // no pixel is drawn twice
  const want = rasterField(balls, [[255, 255, 255], [255, 255, 255], [255, 255, 255], [255, 255, 255]], PX);
  let missed = 0;
  for (let i = 0; i < PX * PX; i++) if (want[i * 4 + 3]! > 0 && !on[i]) missed++;
  expect(missed).toBe(0);
  return share;
}

describe('the loader draws only the squares that hold a bubble', () => {
  it('waiting and working: every visible pixel, and less than a third of the canvas', () => {
    for (const progress of [null, 0.1, 0.5, 0.95]) {
      const e = new SwarmEngine();
      for (let i = 0; i < 240; i++) {
        const P = e.step(1 / 60, input({ progress }));
        if (i % 40 === 39) expect(check(composeBalls(TIGHT, P))).toBeLessThan(0.33);
      }
    }
  });
  it('the tick, the glyphs, droplets and a failure lose nothing either', () => {
    const run = (over: Partial<SwarmInput & FxInput>, frames = 260) => {
      const e = new SwarmEngineFx();
      for (let i = 0; i < 60; i++) e.step(1 / 60, input({ progress: 0.6, lively: 0.6 }));
      for (let i = 0; i < frames; i++) {
        const P = e.step(1 / 60, input({ progress: 0.6, lively: 0.6, ...over }));
        if (i % 26 === 0) check(composeBallsFx(TIGHT, P));
      }
    };
    run({ state: 'ready', progress: 1, finish: 'check2' });
    run({ state: 'ready', progress: 1 });
    run({ state: 'failed' });
    run({ shedSeq: 1 });
    for (const glyph of Object.keys(FORMS).filter((g) => g.startsWith('g:'))) run({ glyph }, 130);
  });
  it('a small loader, or one with the outline ring, is drawn whole', () => {
    const P = new SwarmEngine().step(1 / 60, input());
    const balls = composeBalls(TIGHT, P);
    expect(coverage(balls, 60, false, V)).toBe(6);
    expect(coverage(balls, PX, true, V)).toBe(6);
  });
});

// What PrepareView asks of the swarm (web/src/fx/prepareFx.ts) and that the production forms (check2, glyph set) are in the fx chunk without the lab file.
import { describe, expect, it } from 'vitest';
import { FORMS } from '../../web/src/fx/swarmFx';
import { FX_MIN_PX, flashSeq, prepareFx, type PrepareFxIn } from '../../web/src/fx/prepareFx';

const base: PrepareFxIn = { size: 700, ready: false, failed: false, noRelease: false, notOut: false, cancelling: false, paused: false, offline: false, retries: 0, still: false };
const fx = (o: Partial<PrepareFxIn> = {}) => prepareFx({ ...base, ...o })!;

describe('prepareFx', () => {
  it('small loaders get nothing (solid, unadorned)', () => {
    expect(prepareFx({ ...base, size: FX_MIN_PX - 1 })).toBeUndefined();
    expect(prepareFx({ ...base, size: FX_MIN_PX })).toBeDefined();
  });
  it('default: hybrid colour, lively 0.6, hue drift 5, the tick forms on ready', () => {
    expect(fx()).toMatchObject({ stageColor: 'hybrid', lively: 0.6, hueDrift: 5, finish: 'check2' });
    expect(fx().err).toBeUndefined();
  });
  it('reduced motion / fx off: no forming shape; failed keeps the error (the loader draws the static ring)', () => {
    expect(fx({ still: true }).finish).toBeUndefined();
    expect(fx({ still: true, failed: true })).toMatchObject({ err: 1, errKind: 'fatal' });
  });
  it('the first retry is quiet, later ones flash', () => {
    expect([0, 1, 2, 3].map(flashSeq)).toEqual([0, 0, 1, 2]);
    expect(fx({ retries: 1 }).errSeq).toBe(0);
    expect(fx({ retries: 3 }).errSeq).toBe(2);
  });
  it('persistent failure = crown; quiet failures keep their calm looks; stalled is not an error', () => {
    expect(fx({ failed: true })).toMatchObject({ err: 1, errKind: 'fatal', errStyle: 'crown' });
    expect(fx({ failed: true }).finish).toBeUndefined();
    expect(fx({ noRelease: true })).toMatchObject({ err: 1, errKind: 'nofound' });
    expect(fx({ cancelling: true })).toMatchObject({ err: 1, errKind: 'cancelled' });
    expect(fx({ offline: true })).toMatchObject({ err: 1, errKind: 'offline', glyph: 'g:wifioff' });
    expect(fx({ offline: true, size: 150 }).glyph).toBeUndefined();
  });
  it('glyphs: paused = pause, not out yet = hourglass (no error); never over a ready tick', () => {
    expect(fx({ paused: true }).glyph).toBe('g:pause');
    expect(fx({ notOut: true })).toMatchObject({ glyph: 'g:hourglass' });
    expect(fx({ notOut: true }).err).toBeUndefined();
    expect(fx({ paused: true, ready: true }).glyph).toBeUndefined();
  });
  it('every form and glyph it can ask for exists in the production fx module, and the padlock does not', () => {
    for (const id of ['check2', 'g:pause', 'g:hourglass', 'g:exclaim', 'g:question', 'g:cross', 'g:wifioff']) expect(FORMS[id], id).toBeDefined();
    expect(FORMS['g:lock']).toBeUndefined();
    for (const o of [{ paused: true }, { notOut: true }, { offline: true }, {}] as Partial<PrepareFxIn>[]) {
      const f = fx(o);
      if (f.glyph) expect(FORMS[f.glyph]).toBeDefined();
      if (f.finish) expect(FORMS[f.finish]).toBeDefined();
    }
  });
});

import { IDLE_INPUT } from '../../web/src/fx/swarm';
import { composeBallsFx, SwarmEngineFx, type SwarmInputFx } from '../../web/src/fx/swarmFx';
import { MAX_BALLS, TIGHT } from '../../web/src/fx/swarmScenes';

describe('persistent failure: the swarm is the crown', () => {
  const settle = (motion: 'full' | 'still') => {
    const eng = new SwarmEngineFx();
    let P!: ReturnType<SwarmEngineFx['step']>;
    for (let i = 0; i < 200; i++) P = eng.step(1 / 30, { ...IDLE_INPUT, progress: 0.5, motion, err: 1, errKind: 'fatal', errStyle: 'crown' } as SwarmInputFx);
    return { P, balls: composeBallsFx(TIGHT, P) };
  };
  it('8 cones (a base and a tip capsule each) plus a 2-ball exclamation mark fit in the 20 balls; no ball is left over', () => {
    const { P, balls } = settle('full');
    expect(P.cone).toBeGreaterThan(0.95);
    expect(P.sym).toBeGreaterThan(0.95);
    expect(balls.length).toBe(MAX_BALLS);
    const live = balls.filter((b) => b.r > 0.005);
    expect(live.length).toBe(18);
    expect(Math.max(...balls.map((b) => Math.hypot(b.x2 ?? b.x, b.y2 ?? b.y)))).toBeLessThan(0.43);
  });
  it('reduced motion: no cones, the symbol and the outline ring stay', () => {
    const { P } = settle('still');
    expect(P.cone).toBe(0);
    expect(P.sym).toBeGreaterThan(0.95);
    expect(P.ring).toBeGreaterThan(0.5);
  });
});

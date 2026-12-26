// What PrepareView asks of the swarm (web/src/fx/prepareFx.ts) and that the production forms (check2, glyph set) are in the fx chunk without the lab file.
import { describe, expect, it } from 'vitest';
import { FORMS } from '../../web/src/fx/swarmFx';
import { FX_MIN_PX, flashSeq, prepareFx, type PrepareFxIn, tickTooSlow } from '../../web/src/fx/prepareFx';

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
  it('persistent failure = an exclamation mark; quiet failures keep their calm looks; stalled is not an error', () => {
    expect(fx({ failed: true })).toMatchObject({ err: 1, errKind: 'fatal', glyph: 'g:exclaim' });
    expect(fx({ failed: true }).finish).toBeUndefined();
    expect(fx({ noRelease: true })).toMatchObject({ err: 1, errKind: 'nofound', glyph: 'g:question' });
    expect(fx({ cancelling: true })).toMatchObject({ err: 1, errKind: 'cancelled', glyph: 'g:cross' });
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
    for (const id of ['check2', 'g:pause', 'g:hourglass', 'g:exclaim', 'g:question', 'g:cross', 'g:wifioff', 'g:block', 'g:clock', 'g:drive']) expect(FORMS[id], id).toBeDefined();
    expect(FORMS['g:lock']).toBeUndefined();
    for (const o of [{ paused: true }, { notOut: true }, { offline: true }, {}] as Partial<PrepareFxIn>[]) {
      const f = fx(o);
      if (f.glyph) expect(FORMS[f.glyph]).toBeDefined();
      if (f.finish) expect(FORMS[f.finish]).toBeDefined();
    }
  });
});

import { IDLE_INPUT } from '../../web/src/fx/swarm';
import { SwarmEngineFx, type SwarmInputFx } from '../../web/src/fx/swarmFx';

describe('persistent failure: the swarm forms the error glyph, no spikes', () => {
  it('reduced motion keeps the outline ring as a motion-free cue', () => {
    const eng = new SwarmEngineFx();
    let P!: ReturnType<SwarmEngineFx['step']>;
    for (let i = 0; i < 200; i++) P = eng.step(1 / 30, { ...IDLE_INPUT, progress: 0.5, motion: 'still', err: 1, errKind: 'fatal', glyph: 'g:exclaim' } as SwarmInputFx);
    expect(P.ring).toBeGreaterThan(0.5);
  });
});

describe('a tick the device cannot draw', () => {
  it('is not waited for below 10 frames a second; a TV at 24 to 30 is, also with a third of a second lost to starting the film', () => {
    expect(tickTooSlow(5)).toBe(true); // Samsung's 2022 browser on a machine without a graphics chip
    expect(tickTooSlow(9)).toBe(true);
    expect(tickTooSlow(16)).toBe(false); // 24 a second, a third of it lost
    expect(tickTooSlow(60)).toBe(false);
  });
});

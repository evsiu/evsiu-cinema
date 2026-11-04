// Weather backdrop (web/src/components/weather): the renderer ladder, tiers, blend, adaptive downgrade, and the storm-flash safety limits.
// Ported from the fx3 prototype's 28 browser assertions. The ones that need real pixels (seamless loop per condition, cross-blend pop)
// run here against the state vectors and the flash curve, which is what drives the pixels; the shader itself is exercised in
// tests/e2e (Playwright) on a real GPU or SwiftShader. Browser APIs are replaced by a small fake with a manual clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLASH, FLASH_GLSL, countFlashes, flashAllowed, flashEnv, flashPulse } from '../../web/src/components/weather/wxFlash';
import * as core from '../../web/src/components/weather/wxCore';
import { canvas2dRenderer } from '../../web/src/components/weather/wx2d';
import { wxOverride } from '../../web/src/components/weather/wx';

const { create, vec, tierOf, sizeOf, renderers, Q, N } = core as any;
const CONDS = ['clear', 'partly', 'cloudy', 'rain', 'storm', 'snow', 'fog'];

// ---- fake browser ----------------------------------------------------------------------------------------------------------
type Fake = ReturnType<typeof installFake>;
function installFake(opts: { fx?: string | null; reduced?: boolean; hostW?: number; hostH?: number } = {}) {
  let now = 1000;
  let rafId = 0;
  const rafs = new Map<number, (t: number) => void>();
  const docListeners = new Map<string, Set<() => void>>();
  const canvases: any[] = [];
  const doc: any = {
    hidden: false,
    documentElement: { getAttribute: (k: string) => (k === 'data-fx' ? opts.fx ?? null : null) },
    createElement: () => {
      const c: any = { style: {}, width: 0, height: 0, parentNode: null, setAttribute() {}, getContext: () => null };
      canvases.push(c);
      return c;
    },
    addEventListener: (n: string, f: () => void) => { (docListeners.get(n) ?? docListeners.set(n, new Set()).get(n)!).add(f); },
    removeEventListener: (n: string, f: () => void) => { docListeners.get(n)?.delete(f); },
  };
  const host: any = {
    clientWidth: opts.hostW ?? 560, clientHeight: opts.hostH ?? 160, children: [] as any[],
    insertBefore(c: any) { c.parentNode = host; host.children.unshift(c); },
  };
  const origRemove = (c: any) => { host.children = host.children.filter((x: any) => x !== c); c.parentNode = null; };
  const wrap = () => { for (const c of canvases) c.parentNode && !c.parentNode.removeChild && (c.parentNode.removeChild = origRemove); };
  host.removeChild = origRemove;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !!opts.reduced && /reduce/.test(q) }));
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('requestAnimationFrame', (f: (t: number) => void) => { rafs.set(++rafId, f); return rafId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafs.delete(id); });
  vi.stubGlobal('ResizeObserver', undefined);
  vi.stubGlobal('IntersectionObserver', undefined);
  (globalThis as any).document = doc;
  const g = globalThis as any;
  return {
    doc, host, canvases, wrap,
    get now() { return now; },
    /** advance the clock in 1/60 s ticks, firing the queued animation-frame callbacks each tick */
    run(ms: number, tick = 1000 / 60) {
      const end = now + ms;
      while (now < end) {
        now += tick;
        const cbs = [...rafs.entries()]; rafs.clear();
        for (const [, f] of cbs) f(now);
      }
    },
    hide(v: boolean) { doc.hidden = v; docListeners.get('visibilitychange')?.forEach((f) => f()); },
    clock: () => now,
    g,
  };
}

/** a renderer double that records every draw */
function fakeRenderer(over: { init?: (c: any, lost: () => void) => boolean } = {}) {
  const draws: Array<{ v: Float32Array; ph: number; q: any }> = [];
  let lostCb: (() => void) | null = null;
  const make = () => ({
    init: (c: any, onLost: () => void) => { lostCb = onLost; return over.init ? over.init(c, onLost) : true; },
    draw: (v: Float32Array, ph: number, q: any) => { draws.push({ v: Float32Array.from(v), ph, q: { ...q } }); },
    destroy: () => {},
  });
  return { make, draws, lose: () => lostCb?.() };
}

let F: Fake;
const saved = { gl: renderers.gl, d2: renderers['2d'] };
beforeEach(() => { vi.spyOn(performance, 'now').mockImplementation(() => F.clock()); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); renderers.gl = saved.gl; renderers['2d'] = saved.d2; });

// ---- state vectors ----------------------------------------------------------------------------------------------------------
describe('weather scene state', () => {
  it('has a finite, in-range vector for every condition, day and night', () => {
    for (const c of CONDS) for (const d of [true, false]) {
      const v = vec(c, d);
      expect(v.length).toBe(N);
      for (const x of v) { expect(Number.isFinite(x)).toBe(true); expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(1.2001); }
    }
  });
  it('shows the sun only by day and the moon and stars only by night', () => {
    expect(vec('clear', true)[6]).toBeGreaterThan(0); expect(vec('clear', true)[7]).toBe(0);
    expect(vec('clear', false)[6]).toBe(0); expect(vec('clear', false)[7]).toBeGreaterThan(0); expect(vec('clear', false)[8]).toBeGreaterThan(0);
  });
  it('an unknown condition falls back to clear', () => { expect(Array.from(vec('tornado', true))).toEqual(Array.from(vec('clear', true))); });
  it('the loop is seamless: the flash curve is ~0 where the 8 s loop wraps, so phase 1.0 equals phase 0.0', () => {
    expect(flashEnv(0)).toBe(0);
    expect(flashEnv(0.9999)).toBeLessThan(0.005);
  });
});

// ---- tiers -----------------------------------------------------------------------------------------------------------------
describe('tier and size selection', () => {
  it('auto follows html[data-fx]', () => { F = installFake({ fx: 'lite' }); expect(tierOf('auto')).toBe('lite'); });
  it('auto with no data-fx is full', () => { F = installFake(); expect(tierOf('auto')).toBe('full'); });
  it('auto + prefers-reduced-motion is off (static)', () => { F = installFake({ reduced: true }); expect(tierOf('auto')).toBe('off'); });
  it('data-fx wins over reduced motion only when it is set', () => { F = installFake({ reduced: true, fx: 'full' }); expect(tierOf('auto')).toBe('full'); });
  it('an explicit tier is honoured', () => { F = installFake(); expect(tierOf('lite')).toBe('lite'); });
  it('size auto: chip for a small host, hero for a big one', () => {
    F = installFake();
    expect(sizeOf({ clientWidth: 300, clientHeight: 120 }, 'auto')).toBe('chip');
    expect(sizeOf({ clientWidth: 1280, clientHeight: 720 }, 'auto')).toBe('hero');
    expect(sizeOf({ clientWidth: 300, clientHeight: 400 }, 'auto')).toBe('hero');
    expect(sizeOf({ clientWidth: 1280, clientHeight: 720 }, 'chip')).toBe('chip');
  });
  it('lite on a hero host uses a smaller internal canvas than full (pixel budget ~0.5 MP vs 1.3 MP)', () => {
    F = installFake({ hostW: 1920, hostH: 1080 });
    const r = fakeRenderer(); renderers.gl = r.make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'hero' }); w.render('clear', true);
    const full = w.info();
    w.render('clear', true, 'lite'); const lite = w.info();
    expect(full.w * full.h).toBeLessThanOrEqual(1.3e6 * 1.02);
    expect(lite.w * lite.h).toBeLessThanOrEqual(0.5e6 * 1.02);
    expect(lite.w).toBeLessThan(full.w);
    expect(F.host.children.length).toBe(1);
  });
  it('TV preset: Q.lite is ~0.5 MP at 30 fps', () => { expect(Q.lite.px).toBe(0.5e6); expect(Q.lite.fps).toBe(30); expect(Q.off.fps).toBe(0); });
});

// ---- ladder ----------------------------------------------------------------------------------------------------------------
describe('renderer fallback ladder', () => {
  it('GL missing or refused (software) degrades to the live 2D renderer with a single canvas', () => {
    F = installFake();
    const gl = fakeRenderer({ init: () => false }), d2 = fakeRenderer();
    renderers.gl = gl.make; renderers['2d'] = d2.make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' }); w.render('storm', false);
    expect(w.degraded).toBe(true); expect(w.kind).toBe('2d'); expect(w.fallback).toBe(false);
    expect(F.host.children.length).toBe(1);
    expect(d2.draws.length).toBeGreaterThan(0);
  });
  it('WebGL context lost later -> static frame, still one canvas, no further animation', () => {
    F = installFake();
    const gl = fakeRenderer(), d2 = fakeRenderer();
    renderers.gl = gl.make; renderers['2d'] = d2.make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' }); w.render('rain', true);
    gl.lose();
    expect(w.fallback).toBe(true); expect(w.lost).toBe(true); expect(F.host.children.length).toBe(1);
    const n = d2.draws.length; F.run(1000);
    expect(d2.draws.length).toBe(n); // static: not animating
  });
  it('no renderer at all -> a CSS gradient on the one canvas (never blank, never throws)', () => {
    F = installFake();
    renderers.gl = fakeRenderer({ init: () => false }).make; renderers['2d'] = fakeRenderer({ init: () => false }).make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' });
    expect(() => w.render('snow', true)).not.toThrow();
    expect(w.fallback).toBe(true);
    expect(F.host.children[0].style.background).toMatch(/linear-gradient/);
  });
  it('a renderer that throws in init is treated as unavailable', () => {
    F = installFake();
    renderers.gl = fakeRenderer({ init: () => { throw new Error('boom'); } }).make; renderers['2d'] = fakeRenderer().make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' });
    expect(w.kind).toBe('2d');
  });
  it('the video renderer slot stays open: an extra renderer registers without touching callers', () => {
    F = installFake();
    const v = fakeRenderer(); renderers.video = v.make;
    const w = create(F.host, { renderer: 'video', tier: 'full', size: 'chip' }); w.render('clear', true);
    expect(w.kind).toBe('video'); expect(v.draws.length).toBeGreaterThan(0);
    delete renderers.video;
  });
});

// ---- frame loop ------------------------------------------------------------------------------------------------------------
describe('frame loop', () => {
  const frames = (tier: string, ms: number) => {
    F = installFake();
    const r = fakeRenderer(); renderers.gl = r.make;
    const w = create(F.host, { renderer: 'gl', tier, size: 'chip' }); w.noAdapt = true;
    w.render('rain', true, tier, 'chip', { instant: true });
    const f0 = r.draws.length; F.run(ms);
    return { n: r.draws.length - f0, w, r };
  };
  it('lite is capped near 30 fps', () => { const { n } = frames('lite', 2000); expect(n).toBeGreaterThanOrEqual(20); expect(n).toBeLessThanOrEqual(64); });
  it('off is static (<= 2 frames)', () => { expect(frames('off', 1000).n).toBeLessThanOrEqual(2); });
  it('full runs faster than lite', () => { expect(frames('full', 2000).n).toBeGreaterThan(frames('lite', 2000).n); });
  it('a hidden tab pauses rendering and resumes on return', () => {
    const { w, r } = frames('full', 500);
    F.hide(true); const n = r.draws.length; F.run(500);
    expect(r.draws.length - n).toBe(0);
    F.hide(false); F.run(500); expect(r.draws.length - n).toBeGreaterThan(0);
    w.destroy();
  });
  it('destroy removes the canvas and stops the loop', () => {
    const { w, r } = frames('full', 300);
    w.destroy(); const n = r.draws.length; F.run(500);
    expect(F.host.children.length).toBe(0); expect(r.draws.length).toBe(n);
  });
});

describe('cross-blend', () => {
  it('changing condition eases over the blend time with no pop (largest step < 35% of the total change)', () => {
    F = installFake();
    const r = fakeRenderer(); renderers.gl = r.make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' }); w.noAdapt = true;
    let fake = 1000; w.now = () => fake;
    w.render('clear', true, 'full', 'chip', { instant: true });
    const first = r.draws[r.draws.length - 1].v;
    w.render('rain', true, 'full', 'chip', { ms: 1500 });
    const steps: number[] = []; let prev = first, last = first;
    for (let i = 1; i <= 30; i++) {
      fake = 1000 + i * 50; w.paint();
      const cur = r.draws[r.draws.length - 1].v;
      steps.push(dist(prev, cur)); prev = cur; last = cur;
    }
    const total = dist(first, last);
    expect(total).toBeGreaterThan(0.5);
    expect(Math.max(...steps)).toBeLessThan(total * 0.35);
    // lands on the target exactly
    expect(Array.from(last)).toEqual(Array.from(vec('rain', true)));
  });
});
const dist = (a: Float32Array, b: Float32Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s; };

// ---- adaptive downgrade ----------------------------------------------------------------------------------------------------
describe('frame-time probe', () => {
  const slow = (frameMs: number, seconds: number, tier = 'full') => {
    F = installFake({ hostW: 1280, hostH: 720 });
    const r = fakeRenderer(); renderers.gl = r.make;
    const w = create(F.host, { renderer: 'gl', tier, size: 'hero' });
    const log: string[] = []; w.onTier = (t: string, why: string) => log.push(t + ':' + why);
    w.render('storm', true, tier, 'hero');
    F.run(seconds * 1000, frameMs);
    return { w, log, r };
  };
  it('slow frames (~12 fps) step Full -> Lite -> static', () => {
    const { w, log } = slow(80, 30);
    expect(log[0]).toBe('lite:slow');
    expect(log).toContain('off:slow');
    expect(w.info().tier).toBe('off');
  });
  it('a smooth 60 fps never downgrades', () => { const { w, log } = slow(1000 / 60, 10); expect(log).toEqual([]); expect(w.info().tier).toBe('full'); });
  it('reports the measured frame rate for the diagnostics panel', () => { const { w } = slow(1000 / 60, 3); expect(w.info().fps).toBeGreaterThan(50); expect(w.info().fps).toBeLessThanOrEqual(62); });
});

// ---- ?wx= debug override ---------------------------------------------------------------------------------------------------
describe('?wx= override', () => {
  it('forces a renderer or the static frame', () => {
    expect(wxOverride('?wx=gl')).toEqual({ renderer: 'gl' });
    expect(wxOverride('?a=1&wx=2d')).toEqual({ renderer: '2d' });
    expect(wxOverride('?wx=static')).toEqual({ tier: 'off' });
    expect(wxOverride('?wx=GL')).toEqual({ renderer: 'gl' });
  });
  it('ignores anything else', () => { expect(wxOverride('')).toEqual({}); expect(wxOverride('?wx=video')).toEqual({}); expect(wxOverride('?wxx=gl')).toEqual({}); });
});

// ---- storm flash: photosensitivity ----------------------------------------------------------------------------------------
describe('storm flash is photosensitivity-safe', () => {
  const sample = (t: number) => flashEnv(((t % 8) + 8) % 8 / 8);
  it('at most 2 pulses per 8 s loop', () => {
    const r = countFlashes(sample, 64);
    expect(r.per8sMax).toBeLessThanOrEqual(2);
    expect(r.total).toBe(16); // 2 per loop x 8 loops
  });
  it('never more than 3 flashes in any one second (it is at most 1)', () => {
    const r = countFlashes(sample, 64, 0.002);
    expect(r.perSecondMax).toBeLessThanOrEqual(3);
    expect(r.perSecondMax).toBeLessThanOrEqual(1);
  });
  it('the pulses are at least 3 s apart, wrap-around included', () => {
    const [a, b] = FLASH.at; expect((b - a) * 8).toBeGreaterThan(3); expect((1 - b + a) * 8).toBeGreaterThan(3);
  });
  it('each pulse rises once and decays monotonically: no flicker term', () => {
    for (const c of FLASH.at) {
      let peak = 0, peakAt = 0;
      for (let d = 0; d < 0.3; d += 0.0005) { const v = flashPulse(c, c + d); if (v > peak) { peak = v; peakAt = d; } }
      let prev = peak;
      for (let d = peakAt; d < 0.3; d += 0.0005) { const v = flashPulse(c, c + d); expect(v).toBeLessThanOrEqual(prev + 1e-9); prev = v; }
    }
  });
  it('the shader uses the same curve and has no oscillating term', () => {
    const glsl = FLASH_GLSL.join('\n');
    expect(glsl).not.toMatch(/cos\(|sin\(/);
    expect(glsl).toContain(FLASH.rise.toFixed(4)); expect(glsl).toContain(FLASH.decay.toFixed(1));
    expect(glsl).toContain('u_c.y>.5?e:0.'); // Full tier only
  });
  it('only the Full tier flashes; Lite, Off and reduced motion do not', () => {
    expect(flashAllowed('full', false)).toBe(true);
    expect(flashAllowed('lite', false)).toBe(false);
    expect(flashAllowed('off', false)).toBe(false);
    expect(flashAllowed('full', true)).toBe(false);
  });
  it('the controller passes the flash gate to the renderer: full=1 on Full, 0 on Lite, still on Off', () => {
    F = installFake();
    const r = fakeRenderer(); renderers.gl = r.make;
    const w = create(F.host, { renderer: 'gl', tier: 'full', size: 'chip' }); w.noAdapt = true;
    w.render('storm', true, 'full', 'chip', { instant: true }); expect(r.draws.at(-1)!.q.full).toBeTruthy();
    w.render('storm', true, 'lite', 'chip', { instant: true }); expect(r.draws.at(-1)!.q.full).toBeFalsy();
    w.render('storm', true, 'off', 'chip', { instant: true }); expect(r.draws.at(-1)!.q.still).toBe(true); expect(r.draws.at(-1)!.q.full).toBeFalsy();
  });
  describe('Canvas2D renderer draws the full-frame wash only on a live Full frame', () => {
    const washes = (q: any, ph: number): number => {
      let n = 0;
      const grad = { addColorStop() {} };
      const ctx: any = new Proxy({}, {
        get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => grad : () => ctx),
        set: (_t, k, v) => { if (k === 'fillStyle' && typeof v === 'string' && v.startsWith('rgba(82,92,140')) n++; return true; },
      });
      const r: any = canvas2dRenderer(); r.init({ getContext: () => ctx });
      r.draw(vec('storm', true), ph, { w: 280, h: 160, sc: 1, ...q });
      return n;
    };
    const peak = FLASH.at[0] + FLASH.rise + 0.001;
    it('Full, live, at a pulse -> wash', () => { expect(washes({ full: 1, still: false }, peak)).toBe(1); });
    it('Full, live, between pulses -> none', () => { expect(washes({ full: 1, still: false }, 0.1)).toBe(0); });
    it('Lite at the same instant -> none', () => { expect(washes({ full: 0, still: false }, peak)).toBe(0); });
    it('static frame (Off / reduced motion / fallback) -> none', () => { expect(washes({ full: 0, still: true }, 0.31)).toBe(0); });
  });
});

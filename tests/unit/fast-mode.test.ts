// Fast mode (web/src/app/fast.ts): what it decides while it is on, and that it gives everything back when it is turned off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const store = new Map<string, string>();
let classes: Set<string>;
let dataset: Record<string, string>;
const macro = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(() => {
  vi.resetModules(); // each test starts the app anew: the choice is read once per launch
  store.clear();
  classes = new Set();
  dataset = {};
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  vi.stubGlobal('document', {
    hidden: false,
    documentElement: { dataset, classList: { contains: (c: string) => classes.has(c), toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)) } },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ getContext: () => null }),
    addEventListener: () => {},
    startViewTransition: vi.fn(() => ({ finished: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition: () => {} })),
  });
  const target = new EventTarget();
  vi.stubGlobal('window', Object.assign(target, { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 3 }));
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/141', hardwareConcurrency: 16, deviceMemory: 8 });
});
afterEach(() => vi.unstubAllGlobals());

const start = async () => {
  const fast = await import('../../web/src/app/fast');
  const fx = await import('../../web/src/app/fx');
  const glass = await import('../../web/src/app/glass');
  fast.applyFast();
  fx.applyFx(fx.loadFxPref());
  return { fast, fx, glass };
};

describe('Fast mode', () => {
  it('is off until somebody turns it on, and then kept on this device', async () => {
    const a = await start();
    expect(a.fast.fastMode()).toBe(false);
    a.fast.setFast(true);
    expect(classes.has('fast')).toBe(true);
    vi.resetModules();
    expect((await start()).fast.fastMode()).toBe(true);
  });

  it('wins over Motion and Glass effects, and hands them back as they were', async () => {
    const { fast, fx, glass } = await start();
    fx.setFxPref('full');
    glass.applyGlassMode('full');
    expect([dataset.fx, dataset.glass]).toEqual(['full', 'full']);
    fast.setFast(true);
    glass.refreshGlass();
    expect([dataset.fx, dataset.glass]).toEqual(['off', 'lite']);
    // what they are set to can still be changed meanwhile: it counts later
    fx.setFxPref('lite');
    expect(dataset.fx).toBe('off');
    fast.setFast(false);
    glass.refreshGlass();
    expect([dataset.fx, dataset.glass, classes.has('fast')]).toEqual(['lite', 'full', false]);
  });

  it('is lite on the Zidoo too, whose glass is otherwise drawn once', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 11; Z9X 8K) Gecko/141 evsiuCinemaTV', hardwareConcurrency: 4 });
    const { fast, glass } = await start();
    glass.applyGlassMode('auto');
    expect(classes.has('glass-baked')).toBe(true);
    fast.setFast(true);
    glass.refreshGlass();
    expect([classes.has('glass-baked'), classes.has('glass-lite')]).toEqual([false, true]);
  });

  it('asks for smaller pictures: 1280 for a TV\'s banner, twice the size on a phone with three dots to a pixel', async () => {
    const { fast } = await start();
    const { measureWidth } = await import('../../web/src/art/sizes');
    const el = (w: number, h: number) => ({ offsetWidth: w, offsetHeight: h, getBoundingClientRect: () => ({ width: w, height: h }), closest: () => null }) as unknown as HTMLElement;
    expect(measureWidth(el(160, 240))).toBe(480);
    fast.setFast(true);
    expect(measureWidth(el(160, 240))).toBe(320);
    expect(measureWidth(el(1920, 1080))).toBe(1920);
    classes.add('layout-tv');
    expect(measureWidth(el(1920, 1080))).toBe(1280);
    expect(measureWidth(el(160, 240))).toBe(160); // a poster on a TV was this size already
  });

  it('never previews by itself', async () => {
    const { fast } = await start();
    const { previewsAllowed } = await import('../../web/src/components/Preview');
    expect(previewsAllowed(true)).toBe(true);
    fast.setFast(true);
    expect(previewsAllowed(true)).toBe(false);
  });

  it('a scroll the app starts lands at once', async () => {
    const { fast, glass } = await start();
    dataset.fx = 'full';
    expect(fast.scrollHow()).toBe('smooth');
    fast.setFast(true);
    glass.refreshGlass();
    expect(fast.scrollHow()).toBe('auto');
  });
});

describe('Fast mode: changing page', () => {
  const nav = async (prepare: (() => Promise<unknown> | null) | null = null) => {
    store.set('evsiu.cinema.fast', 'true');
    await start();
    const pf = await import('../../web/src/nav/pageFade');
    pf.setFadePrepare(prepare);
    return pf;
  };

  it('a page that is ready opens in the press itself, with no transition', async () => {
    const pf = await nav();
    const update = vi.fn();
    expect(pf.fadeLocation('/', '/title/movie/1', update)).toBe(false); // the router applies it
    expect((document as unknown as { startViewTransition: unknown }).startViewTransition).not.toHaveBeenCalled();
  });

  it('a tab is marked first, and its page follows in the next frame: no wait for the bar', async () => {
    const pf = await nav();
    const update = vi.fn();
    expect(pf.fadeLocation('/', '/movies', update)).toBe(true);
    expect(pf.fadePending()).toBe('/movies');
    await macro(15);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a page whose answer is on its way gets a moment, never more', async () => {
    const pf = await nav(() => new Promise(() => {}));
    const update = vi.fn();
    const t0 = performance.now();
    expect(pf.fadeLocation('/', '/title/movie/1', update)).toBe(true);
    await macro(10);
    expect(update).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1), { timeout: 1000, interval: 5 });
    expect(performance.now() - t0).toBeGreaterThanOrEqual(pf.FAST_PREP_MS - 5);
  });

  it('only the last of several quick presses is opened', async () => {
    const pf = await nav();
    const [a, b] = [vi.fn(), vi.fn()];
    pf.fadeLocation('/', '/movies', a);
    pf.fadeLocation('/movies', '/shows', b);
    await macro(20);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('Fast mode: the style sheet', () => {
  const css = readFileSync('web/src/styles/fast.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('hides decoration only, and nothing outside Fast mode', () => {
    const hidden = [...css.matchAll(/([^{}]+)\{[^{}]*display: none/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim().replace(/^html\.fast /, '')));
    expect(hidden.sort()).toEqual(['.amb', '.fx-shadow', '.fx-sheen', '.fx-wash', '.seasonal-backdrop']);
    for (const m of css.matchAll(/(?:^|\})\s*([^{}@]+)\{/g)) for (const s of m[1]!.split(',')) expect(s.trim()).toMatch(/^html\.fast |^to$/);
  });
});

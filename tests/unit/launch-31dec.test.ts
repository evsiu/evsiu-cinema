// The launch, 31 Dec 2026: the big picture has the line first, the banner's art is decoded before the app needs it, and nothing at the start waits
// for an answer from the server that it does not need.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { LoadQueue } from '../../web/src/art/loadQueue';

const slot = (h: number, dprW = 390) => ({ offsetWidth: dprW, offsetHeight: h, getBoundingClientRect: () => ({ width: dprW, height: h }), closest: (s: string) => (s.includes('.hero-art') || s === '.hero-poster' ? {} : null) }) as unknown as HTMLElement;

describe('the queue waits for the big picture', () => {
  it('starts nothing above its ceiling, and the rest in order once it is lifted', () => {
    const q = new LoadQueue({ max: 4 });
    const got: string[] = [];
    q.upTo(1);
    q.request(() => got.push('off screen'), 2);
    q.request(() => got.push('on screen'), 1);
    expect(got).toEqual(['on screen']);
    q.upTo(0);
    q.request(() => got.push('on screen 2'), 1);
    q.request(() => got.push('eager'), 0);
    expect(got).toEqual(['on screen', 'eager']);
    q.upTo(9);
    expect(got).toEqual(['on screen', 'eager', 'on screen 2', 'off screen']);
  });
});

describe('who has the line first', () => {
  let input: Record<string, () => void>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    input = {};
    vi.stubGlobal('window', { addEventListener: (t: string, f: () => void) => (input[t] = f), removeEventListener: (t: string) => delete input[t] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  async function start(slow: boolean) {
    const { linkSampler } = await import('../../web/src/data/link');
    vi.spyOn(linkSampler, 'slow', 'get').mockReturnValue(slow);
    const { imageQueue } = await import('../../web/src/art/loader');
    const lead = await import('../../web/src/art/lead');
    const got: string[] = [];
    const me = {};
    lead.takeLead(me);
    imageQueue.request(() => got.push('on screen'), 1);
    imageQueue.request(() => got.push('off screen'), 2);
    lead.afterLead(() => got.push('later'));
    return { lead, me, got };
  }
  it('at home: only what nobody can see waits, until the big picture is in', async () => {
    const { lead, me, got } = await start(false);
    expect(got).toEqual(['on screen']);
    lead.endLead({}); // another page's picture says nothing about this one
    expect(got).toEqual(['on screen']);
    lead.endLead(me);
    expect(got).toEqual(['on screen', 'off screen', 'later']);
    expect(lead.leading()).toBe(false);
  });
  it('on a slow line everything waits', async () => {
    const { lead, me, got } = await start(true);
    expect(got).toEqual([]);
    lead.endLead(me);
    expect(got).toEqual(['on screen', 'off screen', 'later']);
  });
  it('a stuck picture blocks nothing for long', async () => {
    const { lead, got } = await start(true);
    vi.advanceTimersByTime(lead.LEAD_SCREEN_MS);
    expect(got).toEqual(['on screen']);
    vi.advanceTimersByTime(lead.LEAD_MAX_MS);
    expect(got).toEqual(['on screen', 'off screen', 'later']);
  });
  it('a scroll or a key ends it: the person looks at something else', async () => {
    const { got } = await start(true);
    input.keydown!();
    expect(got).toEqual(['on screen', 'off screen', 'later']);
    expect(Object.keys(input)).toEqual([]);
  });
});

describe('the banner of an upright phone', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('is asked for at the size it is shown at, not a class above it for its slow drift', async () => {
    vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844, devicePixelRatio: 3 });
    const { measureWidth } = await import('../../web/src/art/sizes');
    expect(measureWidth(slot(608))).toBe(1280);
    for (const h of [500, 608, 640, 700]) expect(measureWidth(slot(h))).toBeGreaterThanOrEqual(Math.max(390, (h * 2) / 3) * 3);
  });
  it('on an ordinary screen the drift still counts', async () => {
    vi.stubGlobal('window', { innerWidth: 1880, innerHeight: 900, devicePixelRatio: 1 });
    const { measureWidth } = await import('../../web/src/art/sizes');
    expect(measureWidth(slot(900, 1880))).toBe(2560); // 1993 px with it
  });
});

describe('public/boot-hints.js', () => {
  const src = readFileSync(new URL('../../web/public/boot-hints.js', import.meta.url), 'utf8');
  const store: Record<string, string> = {
    'evsiu.cinema.live.profile': '{"id":"p1"}',
    'evsiu.cinema.live.session': '"s"',
    'evsiu.cinema.hero.p1': '/api/img?src=a&w=1280',
    'evsiu.cinema.herologo.p1': '/api/img?src=b&w=800',
  };
  type Entry = { name: string };
  /** runs the script as the browser does; `loaded` says that these files have come in */
  function launch() {
    const asked: string[] = [];
    const window = {} as { __evsiuArt?: { url: string; ok?: boolean }[]; fetch?: unknown };
    const fetch = (window.fetch = (u: string) => (asked.push(u), Promise.resolve(new Response('{}'))));
    const document = { currentScript: { src: 'http://nas:8080/assets/boot-hints-AbC_-123.js' }, createElement: () => ({}), head: { appendChild: () => undefined } };
    class Image { src = ''; decode() { return this.src.includes('src=b') ? Promise.reject(new Error('broken')) : Promise.resolve(); } }
    let told: (names: string[]) => void = () => undefined;
    class PerformanceObserver { constructor(f: (l: { getEntries: () => Entry[] }, me: unknown) => void) { told = (names) => f({ getEntries: () => names.map((name) => ({ name })) }, this); } observe() {} disconnect() { told = () => undefined; } }
    new Function('window', 'document', 'location', 'localStorage', 'fetch', 'Image', 'PerformanceObserver', src)(window, document, { protocol: 'http:', pathname: '/' }, { getItem: (k: string) => store[k] ?? null }, fetch, Image, PerformanceObserver);
    return { asked, window, loaded: (...names: string[]) => told(names) };
  }
  afterEach(() => vi.useRealTimers());
  it('asks for the answers at once, and for the banner’s picture and logo once the app’s own code is in', async () => {
    const { asked, window, loaded } = launch();
    expect(asked).toEqual(['/api/config', '/api/home', '/api/brands', '/api/seasonal-filled']); // found from its built name too
    loaded('http://nas:8080/assets/index-DGBIzXCr.css', 'http://nas:8080/boot-watch.js');
    expect(window.__evsiuArt).toBeUndefined(); // on a slow line they would take it from the code
    loaded('http://nas:8080/assets/index-CeY3sGhM.js');
    await new Promise((r) => setTimeout(r));
    expect(window.__evsiuArt?.map((a) => [a.url, !!a.ok])).toEqual([['/api/img?src=a&w=1280', true], ['/api/img?src=b&w=800', false]]);
    (globalThis as { __evsiuArt?: unknown }).__evsiuArt = window.__evsiuArt;
    const { isDecoded } = await import('../../web/src/art/reveal');
    expect(isDecoded('/api/img?src=a&w=1280')).toBe(true);
    expect(isDecoded('/api/img?src=b&w=800')).toBe(false);
    delete (globalThis as { __evsiuArt?: unknown }).__evsiuArt;
  });
  it('does not wait for ever for a browser that never says so', () => {
    vi.useFakeTimers();
    const { window } = launch();
    vi.advanceTimersByTime(2000);
    expect(window.__evsiuArt).toHaveLength(2);
  });
});

describe('the built page', () => {
  it('asks for the hints first, under a name that is never asked for twice, and waits for no script but the app’s own', async () => {
    const { preloadHints } = await import('../../web/vite.config');
    const p = preloadHints() as unknown as { buildStart: (this: unknown) => Promise<void>; configResolved: (c: { base: string }) => void; transformIndexHtml: { handler: (h: string, c: object) => { tag: string; attrs: Record<string, unknown>; injectTo: string }[] } };
    const files: string[] = [];
    p.configResolved({ base: '/' });
    await p.buildStart.call({ emitFile: (f: { fileName: string }) => files.push(f.fileName) });
    const scripts = p.transformIndexHtml.handler('', { bundle: {} }).filter((t) => t.tag === 'script');
    expect(files[0]).toMatch(/^assets\/boot-hints-[\w-]{8}\.js$/);
    expect(scripts.map((t) => t.attrs.src)).toEqual([`/${files[0]}`, '/boot-watch.js']);
    for (const s of scripts) expect(s).toMatchObject({ attrs: { async: true, fetchpriority: 'high' }, injectTo: 'head-prepend' });
  });
});

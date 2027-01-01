// What a press costs the device once everything is in hand (31 Dec 2026). Each of these was found with a CPU profile of a Fire TV's speed; the
// tests hold the cause away, not the milliseconds (the speed gate measures those).
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const store = new Map<string, string>();
  const none = () => undefined;
  const el = () => ({ nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', style: { setProperty: none }, dataset: {}, classList: { contains: () => false, add: none, remove: none, toggle: none }, setAttribute: none, removeAttribute: none, addEventListener: none, removeEventListener: none, appendChild: none, removeChild: none, getContext: () => null, closest: () => null });
  g.window = g;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.sessionStorage = g.localStorage;
  g.HTMLIFrameElement = class {};
  g.document = { nodeType: 9, nodeName: '#document', documentElement: el(), head: el(), body: el(), activeElement: null, addEventListener: none, removeEventListener: none, createElement: el, querySelector: () => null, querySelectorAll: () => [] };
  g.matchMedia = () => ({ matches: false, addEventListener: none, removeEventListener: none });
  g.getComputedStyle = () => ({ objectFit: 'cover' });
  const heard = new Map<string, Set<(e: unknown) => void>>();
  g.addEventListener = (n: string, f: (e: unknown) => void) => void (heard.get(n) ?? heard.set(n, new Set()).get(n)!).add(f);
  g.removeEventListener = (n: string, f: (e: unknown) => void) => void heard.get(n)?.delete(f);
  g.location = { href: 'http://localhost/', origin: 'http://localhost', search: '', hash: '', pathname: '/' };
});

const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { AppProvider, useApp, useToasts, useVersion } = await import('../../web/src/app/context');
const { smallCopyOf } = await import('../../web/src/art/heroShade');
const { fitsSlot, fitUpgrade } = await import('../../web/src/components/art');
type Source = Parameters<typeof AppProvider>[0]['source'];

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('a message draws itself, not the page', () => {
  it('a card, which only wants the source, is not drawn again when a message comes or when pages refetch', async () => {
    const drawn = { card: 0, layer: 0, data: 0 };
    let app: ReturnType<typeof useApp> | undefined;
    let shown: string[] = [];
    const Card = () => ((app = useApp()), drawn.card++, null);
    const Layer = () => ((shown = useToasts().map((t) => t.text)), drawn.layer++, null);
    const Data = () => (useVersion(), drawn.data++, null);
    const box = Object.assign(document.createElement('div'), { ownerDocument: document });
    const source = { currentProfile: () => null, getSettings: () => ({ theme: 'night' }) } as unknown as Source;
    const root = createRoot(box);
    flushSync(() => root.render(createElement(AppProvider, { source, children: [createElement(Card, { key: 1 }), createElement(Layer, { key: 2 }), createElement(Data, { key: 3 })] })));
    await settle();
    const before = { ...drawn };
    app!.toast('Added to My List', 'ok');
    await settle();
    expect(shown).toEqual(['Added to My List']);
    expect(drawn.card).toBe(before.card);
    expect(drawn.data).toBe(before.data);
    app!.bump();
    await settle();
    expect(drawn.data).toBe(before.data + 1); // what reads data does ask again
    expect(drawn.card).toBe(before.card);
    root.unmount();
  });
});

describe('the text shade is read from the small copy of the picture', () => {
  it('is the very address the hue is read from, so nothing more is downloaded', () => {
    const raw = '/api/img?src=tmdb%3Aoriginal%3A%2Fbd1.jpg&sig=abc';
    expect(smallCopyOf(`${raw}&w=1280`)).toBe(`${raw}&w=96`);
    expect(smallCopyOf(`${raw}&w=960&f=webp`)).toBe(`${raw}&w=96&f=webp`); // a TV
    expect(smallCopyOf(`${raw}&w=960&f=webp&r=4416`)).toBe(`${raw}&w=96&f=webp`); // a second try
  });
  it('a picture with no sizes is read itself', () => {
    expect(smallCopyOf('data:image/svg+xml;charset=utf-8,%3Csvg')).toBeUndefined();
    expect(smallCopyOf('https://image.tmdb.org/t/p/w780/x.jpg')).toBeUndefined();
    expect(smallCopyOf('/api/img?src=x')).toBeUndefined();
  });
});

describe('a picture that came in is not measured again when its slot is known', () => {
  const box = { w: 300, h: 169 };
  it('a picture of the slot\'s own shape fits it', () => {
    expect(fitsSlot(box, 1280, 720)).toBe(true);
    expect(fitsSlot({ w: 200, h: 300 }, 342, 513)).toBe(true);
  });
  it('anything else is measured as before: another shape, or a slot that was not laid out yet', () => {
    expect(fitsSlot({ w: 200, h: 300 }, 1280, 720)).toBe(false); // a wide still in a poster's slot
    expect(fitsSlot(undefined, 1280, 720)).toBe(false);
    expect(fitsSlot({ w: 0, h: 0 }, 1280, 720)).toBe(false);
    expect(fitsSlot(box, 0, 0)).toBe(false);
  });
  it('never says so of a picture the full check would ask for again, bigger', () => {
    const raw = '/api/img?src=tmdb%3Aoriginal%3A%2Fbd1.jpg&sig=abc';
    let asked = 0;
    for (const [w, h] of [[300, 169], [200, 300], [960, 540], [1920, 820], [120, 120]] as const)
      for (const [nw, nh] of [[1280, 720], [342, 513], [1920, 800], [500, 500], [400, 160]] as const) {
        const im = { offsetWidth: w, offsetHeight: h, clientWidth: w, clientHeight: h, naturalWidth: nw, naturalHeight: nh, currentSrc: `${raw}&w=${w}`, src: `${raw}&w=${w}`, getBoundingClientRect: () => ({ width: w, height: h }) } as unknown as HTMLImageElement;
        const up = fitUpgrade(im, raw);
        if (up) asked++;
        if (fitsSlot({ w, h }, nw, nh)) expect(up, `${nw}x${nh} in ${w}x${h}`).toBeUndefined();
      }
    expect(asked).toBeGreaterThan(0); // the full check did ask for some: the loop compares something
  });
});

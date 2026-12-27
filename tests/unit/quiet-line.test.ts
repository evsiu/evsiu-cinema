// The line is measured with nothing else on it: a 12 Mbps line read 4 while two copies of a title's backdrop were loading, and the film was
// sent at a third of what the line carries (26 Dec 2026).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { noteLeft, quietPictures } from '../../web/src/art/quiet';

const pic = (src: string | null, complete: boolean, isConnected = true) => {
  let s = src;
  const on: Record<string, () => void> = {};
  return {
    complete, isConnected, on,
    getAttribute: () => s, setAttribute: (_: string, v: string) => void (s = v), removeAttribute: () => void (s = null),
    addEventListener: (k: string, f: () => void) => void (on[k] = f),
  };
};
type Pic = ReturnType<typeof pic>;
const el = (p: Pic) => p as unknown as HTMLImageElement;
const page = (...images: Pic[]) => vi.stubGlobal('document', { images });
beforeEach(() => page());
afterEach(() => vi.unstubAllGlobals());

test('pictures still loading stop for the measurement and start again after it; loaded ones are not touched', () => {
  const loading = pic('/api/img?a', false), done = pic('/api/img?b', true), drawn = pic('data:image/png;base64,x', false);
  page(loading, done, drawn);
  const resume = quietPictures();
  expect([loading, done, drawn].map((p) => p.getAttribute())).toEqual([null, '/api/img?b', 'data:image/png;base64,x']);
  resume();
  expect(loading.getAttribute()).toBe('/api/img?a');
});

test('a picture given another source, or gone from the page in the meantime, is left alone', () => {
  const other = pic('/api/img?a', false), gone = pic('/api/img?b', false);
  page(other, gone);
  const resume = quietPictures();
  other.setAttribute('src', '/api/img?new');
  gone.isConnected = false;
  resume();
  expect(other.getAttribute()).toBe('/api/img?new');
  expect(gone.getAttribute()).toBeNull();
});

test('a picture whose page was left while it was loading is dropped for good', () => {
  const left = pic('/api/img?a', false, false), landed = pic('/api/img?b', false, false), still = pic('/api/img?c', false, true);
  for (const p of [left, landed, still]) noteLeft(el(p));
  landed.on.load();
  quietPictures()();
  expect([left, landed, still].map((p) => p.getAttribute())).toEqual([null, '/api/img?b', '/api/img?c']);
});

test('a picture the page puts up during the measurement waits for its end too', () => {
  let changed = () => {}, watching = false;
  vi.stubGlobal('MutationObserver', class {
    constructor(f: () => void) { changed = f; }
    observe() { watching = true; }
    disconnect() { watching = false; }
  });
  const first = pic('/api/img?a', false), late = pic('/api/img?late', false);
  page(first);
  const resume = quietPictures();
  page(first, late);
  first.setAttribute('src', '/api/img?sharper');
  changed();
  expect([first, late].map((p) => p.getAttribute())).toEqual([null, null]);
  resume();
  expect([first, late].map((p) => p.getAttribute())).toEqual(['/api/img?sharper', '/api/img?late']);
  expect(watching).toBe(false);
});

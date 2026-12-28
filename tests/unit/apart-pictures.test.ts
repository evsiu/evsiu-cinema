// Safari goes on with a picture nobody shows any more; only stopping the document it loads in ends it (28 Dec 2026, an iPhone on a slow line:
// after Play the pictures of the pages before it still shared the line with the film).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

type Pic = { src: string; onload?: (() => void) | null; onerror?: (() => void) | null; attrs: Record<string, string>; stopped?: boolean };
let frames: { pics: Pic[]; stops: number }[] = [];
const frame = () => {
  const f = { pics: [] as Pic[], stops: 0 };
  frames.push(f);
  return {
    setAttribute() {},
    contentWindow: {
      Image: class { src = ''; attrs: Record<string, string> = {}; constructor() { f.pics.push(this as unknown as Pic); } setAttribute(k: string, v: string) { this.attrs[k] = v; } },
      stop: () => { f.stops++; for (const p of f.pics) p.stopped = true; },
    },
  };
};
const going = () => frames.flatMap((f) => f.pics).filter((p) => !p.stopped).map((p) => p.src);
const load = async () => import('../../web/src/art/apart');
const nop = () => {};

beforeEach(() => {
  vi.resetModules();
  frames = [];
  vi.stubGlobal('window', { webkitConvertPointFromNodeToPage: nop });
  vi.stubGlobal('document', { createElement: frame, body: { append: nop } });
});
afterEach(() => vi.unstubAllGlobals());

test('every other engine loads its pictures as before: no frame', async () => {
  vi.stubGlobal('window', {});
  expect((await load()).loadApart('/a', {}, nop, nop)).toBeUndefined();
  expect(frames).toHaveLength(0);
});

test('what nobody waits for stops, what is still wanted goes on, and the backdrop is not touched', async () => {
  const { loadApart, stopApart } = await load();
  const ok = vi.fn(), gone = vi.fn();
  loadApart('/backdrop', { backdrop: true, first: true }, nop, nop);
  const left = loadApart('/old', {}, gone, gone)!;
  loadApart('/new', {}, ok, nop);
  left();
  stopApart(false);
  expect(going().sort()).toEqual(['/backdrop', '/new']);
  expect(frames[0]!.stops).toBe(0);
  expect(frames[0]!.pics[0]!.attrs.fetchpriority).toBe('high');
  frames[1]!.pics.at(-1)!.onload!();
  expect(ok).toHaveBeenCalledTimes(1);
  expect(gone).not.toHaveBeenCalled();
});

test('nothing is stopped while everything is wanted, also when a new page waits for a picture the old one asked for', async () => {
  const { loadApart, stopApart } = await load();
  loadApart('/same', { backdrop: true }, nop, nop)!();
  loadApart('/same', { backdrop: true }, nop, nop);
  stopApart(true);
  expect(frames[0]!.stops).toBe(0);
});

test('a picture that arrives after its page went tells nobody, and a failed one says so', async () => {
  const { loadApart } = await load();
  const late = vi.fn(), failed = vi.fn();
  loadApart('/a', {}, late, late)!();
  loadApart('/b', {}, nop, failed);
  frames[0]!.pics[0]!.onload!();
  frames[0]!.pics[1]!.onerror!();
  expect(late).not.toHaveBeenCalled();
  expect(failed).toHaveBeenCalledTimes(1);
});

test('a measurement has the line to itself; afterwards what is still wanted loads', async () => {
  const { loadApart, holdApart } = await load();
  loadApart('/a', {}, nop, nop);
  const b = loadApart('/b', { backdrop: true }, nop, nop)!;
  const goOn = holdApart();
  loadApart('/during', {}, nop, nop);
  expect(going()).toEqual([]);
  b();
  goOn();
  expect(going().sort()).toEqual(['/a', '/during']);
});

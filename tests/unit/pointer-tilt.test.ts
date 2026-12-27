// The pointer's lean on a poster is drawn one frame late. When the pointer has left by then, the late drawing must not
// bring the lean back: the poster stayed crooked (seen in Safari's engine on a slow CI runner, 26 Dec).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let frames: Map<number, () => void>;
const paint = () => {
  const now = [...frames.values()];
  frames.clear();
  for (const f of now) f();
};
const card = () => {
  const v: Record<string, string> = {};
  return {
    v,
    style: { setProperty: (k: string, x: string) => void (v[k] = x) },
    classList: { add: () => undefined, remove: () => undefined, contains: () => false },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  };
};
const at = (el: unknown, clientX = 16, clientY = 50) => ({ currentTarget: el as EventTarget, clientX, clientY });

beforeEach(() => {
  frames = new Map();
  let id = 0;
  vi.stubGlobal('document', { documentElement: { classList: { contains: () => false } } });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => (frames.set(++id, f), id));
  vi.stubGlobal('cancelAnimationFrame', (n: number) => void frames.delete(n));
});
afterEach(() => vi.unstubAllGlobals());

test('a poster the pointer has left stays flat', async () => {
  const { pointerLeave, pointerTilt } = await import('../../web/src/nav/focusfx');
  const a = card();
  pointerTilt(at(a));
  paint();
  expect(Number(a.v['--ry'])).toBeLessThan(0);
  pointerTilt(at(a));
  pointerLeave({ currentTarget: a as unknown as EventTarget });
  paint();
  expect(Number(a.v['--ry'])).toBe(0);
});

test('leaving one poster does not stop the lean of the next', async () => {
  const { pointerLeave, pointerTilt } = await import('../../web/src/nav/focusfx');
  const a = card();
  const b = card();
  pointerTilt(at(a));
  pointerTilt(at(b, 90));
  pointerLeave({ currentTarget: a as unknown as EventTarget });
  paint();
  expect(Number(b.v['--ry'])).toBeGreaterThan(0);
});

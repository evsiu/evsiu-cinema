// A sub-tab lights up at the press, before its page is built (web/src/nav/swapMark.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markPressed, noteControl } from '../../web/src/nav/swapMark';

const control = (cls: string, chosen: boolean) => {
  const set = new Set(cls.split(' '));
  return {
    parentElement: null as unknown,
    style: {} as Record<string, string>,
    set,
    getAttribute: (a: string) => (a === 'aria-pressed' ? String(chosen) : null),
    classList: { add: (c: string) => set.add(c), remove: (c: string) => set.delete(c), contains: (c: string) => set.has(c) },
  };
};
const group = (...xs: ReturnType<typeof control>[]) => {
  const parent = { children: xs };
  for (const x of xs) x.parentElement = parent;
  return xs;
};
const press = (x: ReturnType<typeof control>) => noteControl(x as unknown as HTMLElement);
let frames: (() => void)[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
});
afterEach(() => vi.unstubAllGlobals());

describe('the pressed sub-tab', () => {
  it.each(['on', 'active', 'is-selected'])('takes the mark (%s) at once and gives it back before React draws the change', (cls) => {
    const [guide, channels] = group(control(`seg ${cls}`, true), control('seg', false));
    press(channels!);
    const undo = markPressed()!;
    expect(channels!.set.has(cls)).toBe(true);
    expect(guide!.set.has(cls)).toBe(false);
    undo();
    expect(channels!.set.has(cls)).toBe(false);
    expect(guide!.set.has(cls)).toBe(true);
    // a frame asked for earlier must not mark it again
    frames.forEach((f) => f());
    expect(channels!.set.has(cls)).toBe(false);
  });
  it('shows the mark again in the frame when React wrote the classes anew in between (the focus ring moved by a click)', () => {
    const [, b] = group(control('seg on', true), control('seg', false));
    press(b!);
    const undo = markPressed()!;
    b!.set.delete('on');
    frames[0]!();
    expect(b!.set.has('on')).toBe(true);
    undo();
  });
  it('leaves alone: the one already chosen, a group with several choices, a control outside a group, and a press handled before', () => {
    const [a, b] = group(control('seg on', true), control('seg', false));
    press(a!);
    expect(markPressed()).toBeNull();
    const [, , c] = group(control('chip on', true), control('chip on', true), control('chip', false));
    press(c!);
    expect(markPressed()).toBeNull();
    const [d] = group(control('btn', false));
    press(d!);
    expect(markPressed()).toBeNull();
    press(b!);
    expect(markPressed()).not.toBeNull();
    expect(markPressed()).toBeNull();
  });
});

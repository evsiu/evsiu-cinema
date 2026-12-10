// Fire TV typing jank (10 Dec): poster downloads are held while letters are typed, and let go once typing pauses.
import { afterEach, describe, expect, it, vi } from 'vitest';

async function loaderAs(tv: boolean) {
  vi.resetModules();
  const cls = tv ? 'layout-tv' : '';
  vi.stubGlobal('document', { documentElement: { className: cls, classList: { contains: (c: string) => c === cls } } });
  vi.stubGlobal('navigator', { userAgent: 'test', deviceMemory: 2, hardwareConcurrency: 4 });
  return import('../../web/src/art/loader');
}

describe('noteTyping', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('on a TV holds the image queue while letters come, and lets go once typing pauses', async () => {
    vi.useFakeTimers();
    const l = await loaderAs(true);
    l.noteTyping();
    expect(l.imageQueue.isHeld).toBe(true);
    vi.advanceTimersByTime(l.TYPING_HOLD_MS - 100);
    l.noteTyping(); // the next letter keeps it held
    vi.advanceTimersByTime(l.TYPING_HOLD_MS - 100);
    expect(l.imageQueue.isHeld).toBe(true);
    vi.advanceTimersByTime(200);
    expect(l.imageQueue.isHeld).toBe(false);
  });

  it('a held picture starts once typing pauses', async () => {
    vi.useFakeTimers();
    const l = await loaderAs(true);
    l.noteTyping();
    let started = 0;
    for (let i = 0; i < 10; i++) l.imageQueue.request(() => { started++; }, 3, i);
    expect(started).toBe(0);
    vi.advanceTimersByTime(l.TYPING_HOLD_MS + 1);
    expect(started).toBeGreaterThan(0);
  });

  it('a computer or phone is not held (its results are tapped / its decoder keeps up)', async () => {
    const l = await loaderAs(false);
    l.noteTyping();
    expect(l.imageQueue.isHeld).toBe(false);
  });
});

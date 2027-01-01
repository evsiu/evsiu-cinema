// Page and tab switches cross-fade (web/src/nav/pageFade.ts): old out while new in, with the new screen captured only once the
// route has committed and its pictures are in (art/reveal.ts). Where View Transitions don't exist, the change applies at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fadeCommitted, fadeHoldMs, fadeLocation, fadePending, fadesBetween, fadeSwap, fadeSupported, LATE_WAIT_MS, PREP_MS, setFadePrepare, SKELETON_WAIT_MS, SLIDE_MAX_MS, SLIDE_MS, subscribePending, WAIT_MS } from '../../web/src/nav/pageFade';
import { HOLD_MS, holdReveal, navigated, revealDone, whenRevealed } from '../../web/src/art/reveal';

type Cb = () => Promise<void> | void;
let done: Promise<void>[] = [];
let pages: { style: Record<string, string>; dataset: Record<string, string> }[] = [];
const macro = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

function fakeDoc(withVT: boolean, classes: string[] = []) {
  const d: Record<string, unknown> = {
    hidden: false,
    documentElement: { classList: { contains: (c: string) => classes.includes(c) } },
    querySelector: () => null,
    querySelectorAll: (sel: string) => (sel.includes('.page') ? pages : pages.filter((p) => p.dataset.pfFresh)),
  };
  // the browser captures the old screen, then calls back (a microtask here); `finished` follows the callback
  if (withVT)
    d.startViewTransition = (cb: Cb) => {
      const updateCallbackDone = Promise.resolve().then(() => cb());
      done.push(updateCallbackDone);
      return { finished: updateCallbackDone, updateCallbackDone, skipTransition: () => {} };
    };
  (globalThis as { document?: unknown }).document = d;
}

beforeEach(() => {
  done = [];
  pages = [];
});
afterEach(async () => {
  // every transition a test started has ended before the next test
  fadeCommitted();
  await Promise.all(done);
  vi.useRealTimers();
  delete (globalThis as { document?: unknown }).document;
});

describe('which switches cross-fade', () => {
  it('fades a page switch, not a query change, never the player, never under a poster zoom-back', () => {
    expect(fadesBetween('/', '/movies')).toBe(true);
    expect(fadesBetween('/live', '/live/sports')).toBe(true);
    expect(fadesBetween('/search', '/search')).toBe(false); // typing in search updates ?q=
    expect(fadesBetween('/', '/play/123')).toBe(false);
    expect(fadesBetween('/play/123', '/title/movie/1')).toBe(false);
    expect(fadesBetween('/title/movie/1', '/', true)).toBe(false);
  });
});

describe('page cross-fade', () => {
  it('without View Transitions the router applies the change itself (Tizen, old Safari)', () => {
    fakeDoc(false);
    expect(fadeSupported()).toBe(false);
    const update = vi.fn();
    expect(fadeLocation('/', '/title/movie/1', update)).toBe(false);
    expect(update).not.toHaveBeenCalled();
    fadeSwap(update);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('applies the change inside the transition and captures the new screen only after the route committed', async () => {
    fakeDoc(true);
    const update = vi.fn();
    let captured = false;
    expect(fadeLocation('/', '/title/movie/1', update)).toBe(true);
    expect(update).not.toHaveBeenCalled(); // the old screen is captured first
    void done[0]!.then(() => (captured = true));
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
    const p = { style: {} as Record<string, string>, dataset: {} as Record<string, string> };
    pages = [p];
    await macro();
    expect(captured).toBe(false); // still waiting for the route to commit
    fadeCommitted();
    expect(p.style.animation).toBe('none'); // the page doesn't fade in on its own as well
    await done[0];
    expect(captured).toBe(true);
    expect(p.dataset.pfFresh).toBeUndefined(); // no mark left behind
  });

  it('a switch made while one is running applies at once (rapid presses stay live)', async () => {
    fakeDoc(true);
    expect(fadeLocation('/', '/title/movie/1', vi.fn())).toBe(true);
    expect(fadeLocation('/title/movie/1', '/shows', vi.fn())).toBe(false);
    await Promise.resolve();
  });

  it('Back pressed before the browser calls back wins: the older page is never put over it', async () => {
    fakeDoc(true);
    const older = vi.fn();
    expect(fadeLocation('/title/movie/1', '/mylist', older)).toBe(true);
    expect(fadeLocation('/mylist', '/title/movie/1', vi.fn())).toBe(false); // the router shows this one at once
    await done[0];
    expect(older).not.toHaveBeenCalled();
  });

  it('never holds the old screen longer than WAIT_MS', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeDoc(true);
    let finished = false;
    expect(fadeLocation('/', '/title/movie/1', vi.fn())).toBe(true);
    void done[0]!.then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(WAIT_MS - 10);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(finished).toBe(true);
  });

  it('an in-page tab swap runs its update inside the transition, without waiting for a route', async () => {
    fakeDoc(true);
    const update = vi.fn();
    fadeSwap(update);
    expect(update).not.toHaveBeenCalled();
    await done[0];
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('reveal under a cross-fade', () => {
  it('a page that came in by the cross-fade (no entry animation) still holds for its pictures, and whenRevealed waits for them', async () => {
    (globalThis as { document?: unknown }).document = {};
    navigated();
    const set = new Set(['page']);
    const p = {
      classList: { add: (c: string) => set.add(c), remove: (c: string) => set.delete(c), contains: (c: string) => set.has(c) },
      getAnimations: () => [],
      style: { animation: 'none' } as Record<string, string>,
      dataset: { pfFresh: '1' } as Record<string, string>,
      querySelectorAll: () => [],
    };
    const img = { isConnected: true, closest: () => p } as unknown as HTMLElement;
    const a = {};
    holdReveal(a, img);
    let ready = false;
    const w = whenRevealed().then(() => (ready = true));
    await macro(1);
    expect(set.has('rv-hold')).toBe(true);
    expect(ready).toBe(false);
    revealDone(a);
    await w;
    expect(ready).toBe(true);
    expect(set.has('rv-hold')).toBe(false);
    expect(HOLD_MS).toBeLessThan(WAIT_MS);
  });

  it('resolves at once when no page holds', async () => {
    (globalThis as { document?: unknown }).document = {};
    navigated();
    await expect(whenRevealed()).resolves.toBeUndefined();
  });
});

describe('a switch whose page is not ready yet (code / first answer still coming)', () => {
  afterEach(() => setFadePrepare(null));

  it('marks the new tab at once, keeps the screen live, and starts the fade only when the page is ready', async () => {
    fakeDoc(true);
    let ready!: () => void;
    setFadePrepare(() => new Promise<void>((r) => (ready = r)));
    const seen: (string | null)[] = [];
    const off = subscribePending(() => seen.push(fadePending()));
    const update = vi.fn();
    expect(fadeLocation('/title/movie/1', '/movies', update)).toBe(true);
    expect(fadePending()).toBe('/movies');
    await macro();
    expect(done).toHaveLength(0); // no transition yet: nothing is frozen while the page loads
    ready();
    await macro();
    expect(done).toHaveLength(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(fadePending()).toBe('/movies');
    fadeCommitted('/movies'); // the route itself now says which tab is on
    expect(seen).toEqual(['/movies', null]);
    off();
  });

  it('starts anyway after PREP_MS when the page is slow', async () => {
    vi.useFakeTimers();
    fakeDoc(true);
    setFadePrepare(() => new Promise<void>(() => {}));
    const update = vi.fn();
    fadeLocation('/', '/sports', update);
    await vi.advanceTimersByTimeAsync(PREP_MS - 5);
    expect(done).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toHaveLength(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a page that used up its PREP_MS is not waited for a second time as long, and holds for its pictures no longer than that', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeDoc(true);
    setFadePrepare(() => new Promise<void>(() => {}));
    fadeLocation('/', '/service/netflix', vi.fn());
    await vi.advanceTimersByTimeAsync(PREP_MS);
    expect(fadeHoldMs()).toBeLessThan(LATE_WAIT_MS);
    let finished = false;
    void done[0]!.then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(LATE_WAIT_MS - 10);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(finished).toBe(true);
    // one whose answer came in time keeps the whole wait for its pictures
    fadeCommitted();
    setFadePrepare(() => Promise.resolve());
    fadeLocation('/service/netflix', '/genre/scifi', vi.fn());
    await vi.advanceTimersByTimeAsync(5);
    expect(fadeHoldMs()).toBe(HOLD_MS);
  });

  it('a newer press replaces one still getting ready: only the latest is applied', async () => {
    fakeDoc(true);
    const waits: (() => void)[] = [];
    setFadePrepare(() => new Promise<void>((r) => waits.push(r)));
    const first = vi.fn();
    const second = vi.fn();
    fadeLocation('/', '/movies', first);
    fadeLocation('/title/movie/1', '/shows', second);
    expect(fadePending()).toBe('/shows');
    waits.forEach((r) => r());
    await macro();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('a page that is already in hand fades at once', async () => {
    fakeDoc(true);
    setFadePrepare(() => null);
    const update = vi.fn();
    fadeLocation('/', '/title/movie/1', update);
    expect(fadePending()).toBe(null);
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe('a page still on its loading placeholders', () => {
  it('is captured after a short look (SKELETON_WAIT_MS), not the whole budget: the screen is frozen meanwhile', async () => {
    vi.useFakeTimers();
    fakeDoc(true);
    (document as unknown as { querySelector: (s: string) => unknown }).querySelector = (sel: string) => (sel.includes('aria-busy') ? {} : null);
    let captured = false;
    fadeLocation('/title/movie/1', '/sports', () => {});
    await vi.advanceTimersByTimeAsync(0);
    void done[0]!.then(() => (captured = true));
    fadeCommitted();
    await vi.advanceTimersByTimeAsync(SKELETON_WAIT_MS - 20);
    expect(captured).toBe(false);
    await vi.advanceTimersByTimeAsync(60);
    expect(captured).toBe(true);
    expect(SKELETON_WAIT_MS).toBeLessThan(WAIT_MS);
  });
});

describe('the top bar answers first (TVs 23 Dec 2026, every device 24 Dec)', () => {
  const narrow = (yes: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: yes }));
  afterEach(() => vi.unstubAllGlobals());

  it.each([['a computer', []], ['a TV', ['layout-tv']], ['the Zidoo', ['layout-tv', 'glass-baked']]])('%s: marks the new tab at the press and builds the page only once the underline has slid', async (_name, classes) => {
    vi.useFakeTimers();
    narrow(false);
    fakeDoc(true, classes);
    const update = vi.fn();
    expect(fadeLocation('/', '/movies', update)).toBe(true);
    expect(fadePending()).toBe('/movies');
    await vi.advanceTimersByTimeAsync(SLIDE_MS - 10);
    expect(done).toHaveLength(0); // the screen is still live
    await vi.advanceTimersByTimeAsync(20);
    expect(update).toHaveBeenCalledTimes(1);
    expect(fadePending()).toBe('/movies'); // not back to the old tab while the new page is being built
    fadeCommitted('/movies');
    expect(fadePending()).toBeNull();
  });
  it('a busy screen: the slide is counted from the first drawn frame', async () => {
    vi.useFakeTimers();
    narrow(false);
    fakeDoc(true);
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
    fadeLocation('/', '/movies', vi.fn());
    await vi.advanceTimersByTimeAsync(300); // busy: no frame yet, the underline has not moved
    expect(done).toHaveLength(0);
    frames.shift()!();
    frames.shift()!();
    await vi.advanceTimersByTimeAsync(SLIDE_MS - 30);
    expect(done).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30);
    expect(done).toHaveLength(1);
    fadeCommitted('/movies');
  });
  it('a screen that never draws does not hold the page for ever', async () => {
    vi.useFakeTimers();
    narrow(false);
    fakeDoc(true);
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    fadeLocation('/', '/movies', vi.fn());
    await vi.advanceTimersByTimeAsync(SLIDE_MAX_MS + 10);
    expect(done).toHaveLength(1);
    fadeCommitted('/movies');
  });
  it('a phone has no underline: the tab is marked at once and nothing waits', () => {
    narrow(true);
    fakeDoc(true);
    expect(fadeLocation('/', '/movies', vi.fn())).toBe(true);
    expect(fadePending()).toBe('/movies');
    expect(done).toHaveLength(1);
    fadeCommitted('/movies');
  });
  it('the mark goes away by itself when the pressed address sent on to another one', async () => {
    vi.useFakeTimers();
    narrow(true);
    fakeDoc(true);
    fadeLocation('/', '/live', vi.fn());
    fadeCommitted('/live/guide');
    expect(fadePending()).toBe('/live');
    await vi.advanceTimersByTimeAsync(1600);
    expect(fadePending()).toBeNull();
  });
  it.each([['/', '/profiles'], ['/profiles', '/'], ['/', '/title/movie/1'], ['/title/movie/1', '/movies'], ['/live', '/live/guide']])('no wait from %s to %s: the underline has nowhere to slide', (from, to) => {
    narrow(false);
    fakeDoc(true, ['layout-tv']);
    expect(fadeLocation(from, to, vi.fn())).toBe(true);
    expect(done).toHaveLength(1);
    fadeCommitted(to);
    expect(fadePending()).toBeNull();
  });
  it('the slide is over when the browser stops drawing (one frame after it was asked), on every layout', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../../web/src/styles/zl-black-glass.css', import.meta.url), 'utf8');
    const slides = [...css.matchAll(/\.tab-underline\.ready \{ transition: transform (\d+)ms/g)].map((m) => Number(m[1]));
    expect(slides).toHaveLength(1);
    expect(slides[0]).toBeLessThanOrEqual(SLIDE_MS + 16);
  });
  it('a 4K box never blends two pictures: an in-page switch is applied at once', () => {
    fakeDoc(true, ['layout-tv', 'glass-baked']);
    const update = vi.fn();
    fadeSwap(update);
    expect(update).toHaveBeenCalledTimes(1);
    expect(done).toHaveLength(0);
  });
});

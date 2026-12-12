// One coherent reveal per page (web/src/art/reveal.ts): a new page holds until its eager art has decoded (or HOLD_MS), then shows as one.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MS, handOver, holdReveal, isDecoded, navigated, noteDecoded, revealDone, whenRevealed } from '../../web/src/art/reveal';

type Anim = { currentTime: number | null; playState: string };
function page(classes: string[], anims: Anim[] = [{ currentTime: 0, playState: 'running' }]) {
  const set = new Set(['page', ...classes]);
  const p = {
    classList: { add: (c: string) => set.add(c), remove: (c: string) => set.delete(c), contains: (c: string) => set.has(c) },
    getAnimations: () => anims,
    style: {} as Record<string, string>,
    querySelectorAll: () => [],
    has: (c: string) => set.has(c),
  };
  const img = (): HTMLElement => ({ isConnected: true, closest: () => p }) as unknown as HTMLElement;
  return { p, img };
}
const tick = () => new Promise<void>((r) => queueMicrotask(r));

beforeAll(() => {
  (globalThis as { document?: unknown }).document ??= {};
});
afterEach(() => vi.useRealTimers());
beforeEach(() => navigated());

describe('page reveal', () => {
  it('holds a new page until every eager picture has decoded, then releases it once', async () => {
    const { p, img } = page([]);
    const a = {}, b = {};
    holdReveal(a, img());
    holdReveal(b, img());
    await tick();
    expect(p.has('rv-hold')).toBe(true);
    expect(revealDone(a)).toBe(true); // shows with the page: no fade of its own
    expect(p.has('rv-hold')).toBe(true);
    expect(revealDone(b)).toBe(true);
    expect(p.has('rv-hold')).toBe(false);
    expect(p.has('rv-quick')).toBe(false); // released at once: the normal entry
  });

  it('shows the page anyway after HOLD_MS; a picture that missed it eases in on its own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { p, img } = page([]);
    const a = {};
    holdReveal(a, img());
    await tick();
    expect(p.has('rv-hold')).toBe(true);
    vi.advanceTimersByTime(HOLD_MS);
    expect(p.has('rv-hold')).toBe(false);
    expect(p.has('rv-quick')).toBe(true); // the wait is taken out of its entry fade
    expect(revealDone(a)).toBe(false);
  });

  it('never hides a page that is already showing (entry animation under way, replacing a peek or a skeleton)', async () => {
    for (const { p, img } of [page([], [{ currentTime: 200, playState: 'running' }]), page(['no-enter']), page(['after-skeleton']), page([], [])]) {
      const a = {};
      holdReveal(a, img());
      await tick();
      expect(p.has('rv-hold')).toBe(false);
      expect(revealDone(a)).toBe(false);
    }
  });

  it('holds a page only on its first paint (a hero rotating later never hides it)', async () => {
    const { p, img } = page([]);
    const a = {};
    holdReveal(a, img());
    await tick();
    revealDone(a);
    const b = {};
    holdReveal(b, img());
    await tick();
    expect(p.has('rv-hold')).toBe(false);
  });

  it('a picture decoded before the batch is flushed counts as with the page', async () => {
    const { p, img } = page([]);
    const a = {};
    holdReveal(a, img());
    expect(revealDone(a)).toBe(true);
    await tick();
    expect(p.has('rv-hold')).toBe(false);
  });

  it('never hides a page again once one has shown since the navigation (a page element replaced under its route)', async () => {
    const first = page([]);
    const a = {};
    holdReveal(a, first.img());
    await tick();
    revealDone(a);
    const second = page([]);
    const b = {};
    holdReveal(b, second.img());
    await tick();
    expect(second.p.has('rv-hold')).toBe(false);
    navigated();
    const third = page([]);
    holdReveal({}, third.img());
    await tick();
    expect(third.p.has('rv-hold')).toBe(true);
  });

  it('remembers decoded pictures', () => {
    expect(isDecoded('/api/img?u=x&w=800')).toBe(false);
    noteDecoded('/api/img?u=x&w=800');
    expect(isDecoded('/api/img?u=x&w=800')).toBe(true);
  });
});

describe('page reveal: same pathname', () => {
  it('a location change that keeps the pathname never hides the page that is showing', async () => {
    navigated('/');
    const first = page([]);
    const a = {};
    holdReveal(a, first.img());
    await tick();
    expect(first.p.has('rv-hold')).toBe(true);
    revealDone(a);
    expect(first.p.has('rv-hold')).toBe(false);
    navigated('/'); // e.g. ?layout=tv replaced away: same page
    const again = page([]);
    const b = {};
    holdReveal(b, again.img());
    await tick();
    expect(again.p.has('rv-hold')).toBe(false);
    navigated('/movies'); // a real move may hold again
    const next = page([]);
    const c = {};
    holdReveal(c, next.img());
    await tick();
    expect(next.p.has('rv-hold')).toBe(true);
    revealDone(c);
  });
});

describe('page reveal: an unseen page handed over', () => {
  it('a held peek replaced before it showed lets the full page hold, within what is left of the budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    navigated('/title/movie/x');
    const peek = page([]);
    const pk = {};
    holdReveal(pk, peek.img());
    await tick();
    expect(peek.p.has('rv-hold')).toBe(true);
    vi.advanceTimersByTime(HOLD_MS - 100);
    handOver(pk); // the full page arrived while the peek was still unseen
    const full = page([]);
    const logo = {};
    holdReveal(logo, full.img());
    await tick();
    expect(full.p.has('rv-hold')).toBe(true); // holds for its own logo...
    vi.advanceTimersByTime(100);
    expect(full.p.has('rv-hold')).toBe(false); // ...but only for what was left of the one budget
  });

  it('a cross-fade waiting on the peek is not let go before the full page has registered its own hold', async () => {
    await new Promise((r) => setTimeout(r, HOLD_MS + 20)); // holds left by earlier tests run out
    navigated('/title/movie/y');
    const peek = page([]);
    const pk = {};
    holdReveal(pk, peek.img());
    await tick();
    let ready = false;
    void whenRevealed().then(() => (ready = true));
    await tick();
    handOver(pk);
    const full = page([]);
    const logo = {};
    holdReveal(logo, full.img()); // same commit as the hand-over
    for (let i = 0; i < 5; i++) await tick();
    expect(full.p.has('rv-hold')).toBe(true);
    expect(ready).toBe(false); // still waiting: the full page holds now
    revealDone(logo);
    for (let i = 0; i < 3; i++) await tick();
    expect(ready).toBe(true);
  });
});

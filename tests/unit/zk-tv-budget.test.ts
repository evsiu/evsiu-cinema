import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTvGovernor, createTvPace } from '../../web/src/fx/tvBudget';

function setup(ua: string, store: Record<string, string> = {}) {
  vi.stubGlobal('navigator', { userAgent: ua });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v), removeItem: (k: string) => void delete store[k] });
  return store;
}
const feed = (g: ReturnType<typeof createTvGovernor>, gap: number, n: number) => {
  for (let i = 0; i < n; i++) g.sample(gap, 33.3, true);
};
const GENERIC_TV = 'Mozilla/5.0 (Linux; Android 11; BRAVIA 4K) Chrome/90';
const FIRE_TV = 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) Chrome/85 evsiuCinemaTV/0.16';

describe('TV swarm DPR governor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('never caps a non-TV layout', () => {
    setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    expect(g.cap(2, false)).toBe(2);
  });
  it('starts at DPR 1 on a TV, whatever the screen reports', () => {
    setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    expect(g.cap(2, true)).toBe(1);
    expect(g.cap(3, true)).toBe(1);
  });
  it('a Fire TV never leaves DPR 1', () => {
    const store = setup(FIRE_TV);
    const g = createTvGovernor(() => true, () => 3840);
    feed(g, 33.3, 60);
    expect(g.cap(2, true)).toBe(1);
    expect(store['evsiu-tv-dpr-v3']).toBe('1');
  });
  it('a healthy large non-Fire TV with a passed probe trials DPR 2 and keeps it when the trial is on target', () => {
    const store = setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    feed(g, 33.3, 45);
    expect(g.cap(2, true)).toBe(2);
    feed(g, 34, 45);
    expect(g.cap(2, true)).toBe(2);
    expect(store['evsiu-tv-dpr-v3']).toBe('2');
  });
  it('a failed trial goes back to DPR 1 and is remembered', () => {
    const store = setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    feed(g, 33.3, 45);
    expect(g.cap(2, true)).toBe(2);
    feed(g, 60, 45);
    expect(g.cap(2, true)).toBe(1);
    expect(store['evsiu-tv-dpr-v3']).toBe('1');
    // a new mount reads the decision and does not trial again
    const g2 = createTvGovernor(() => true, () => 3840);
    feed(g2, 33.3, 90);
    expect(g2.cap(2, true)).toBe(1);
  });
  it('waits for the GPU probe instead of settling on 1 before it has an answer', () => {
    const store = setup(GENERIC_TV);
    let probe: boolean | null = null;
    const g = createTvGovernor(() => probe, () => 3840);
    feed(g, 33.3, 45);
    expect(store['evsiu-tv-dpr-v3']).toBeUndefined();
    probe = true;
    feed(g, 33.3, 45);
    expect(g.cap(2, true)).toBe(2);
  });
  it('no trial without a passed probe or on a small screen', () => {
    setup(GENERIC_TV);
    const a = createTvGovernor(() => null, () => 3840);
    feed(a, 33.3, 45);
    expect(a.cap(2, true)).toBe(1);
    setup(GENERIC_TV);
    const b = createTvGovernor(() => true, () => 1920);
    feed(b, 33.3, 45);
    expect(b.cap(2, true)).toBe(1);
  });
});

describe('TV loader pace', () => {
  afterEach(() => vi.unstubAllGlobals());
  const run = (p: ReturnType<typeof createTvPace>, gap: number, n = 160) => {
    for (let i = 0; i < n; i++) p.refresh(gap);
  };

  it('a 60 Hz box that holds it draws every refresh', () => {
    const store = setup(GENERIC_TV);
    const p = createTvPace(() => true);
    run(p, 16.7);
    expect(p.fps()).toBe(60);
    expect(store['evsiu-tv-fps-v2']).toBeUndefined();
  });
  it('a Fire TV is measured like any TV, a failed GPU probe stays at 30', () => {
    setup(FIRE_TV);
    const p = createTvPace(() => true);
    expect(p.fps()).toBe(60);
    run(p, 33.3);
    expect(p.fps()).toBe(30);
    setup(GENERIC_TV);
    expect(createTvPace(() => false).fps()).toBe(30);
  });
  it('a box that misses goes to 30, for good only the second time in a row', () => {
    const store = setup(GENERIC_TV);
    const a = createTvPace(() => true);
    run(a, 33.3);
    expect(a.fps()).toBe(30);
    const b = createTvPace(() => true);
    expect(b.fps()).toBe(60);
    run(b, 33.3);
    expect(store['evsiu-tv-fps-v2']).toBe('30');
    expect(createTvPace(() => true).fps()).toBe(30);
  });
  it('a slow start of the page is not held against the box', () => {
    setup(GENERIC_TV);
    const p = createTvPace(() => true);
    run(p, 120, 5);
    run(p, 16.7);
    expect(p.fps()).toBe(60);
  });
});

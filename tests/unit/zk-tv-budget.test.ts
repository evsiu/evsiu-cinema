import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTvGovernor } from '../../web/src/fx/tvBudget';

function setup(ua: string, store: Record<string, string> = {}) {
  vi.stubGlobal('navigator', { userAgent: ua });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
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
    expect(store['evsiu-tv-dpr']).toBe('1');
  });
  it('a healthy large non-Fire TV with a passed probe trials DPR 2 and keeps it when the trial is on target', () => {
    const store = setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    feed(g, 33.3, 45);
    expect(g.cap(2, true)).toBe(2);
    feed(g, 34, 45);
    expect(g.cap(2, true)).toBe(2);
    expect(store['evsiu-tv-dpr']).toBe('2');
  });
  it('a failed trial goes back to DPR 1 and is remembered', () => {
    const store = setup(GENERIC_TV);
    const g = createTvGovernor(() => true, () => 3840);
    feed(g, 33.3, 45);
    expect(g.cap(2, true)).toBe(2);
    feed(g, 60, 45);
    expect(g.cap(2, true)).toBe(1);
    expect(store['evsiu-tv-dpr']).toBe('1');
    // a new mount reads the decision and does not trial again
    const g2 = createTvGovernor(() => true, () => 3840);
    feed(g2, 33.3, 90);
    expect(g2.cap(2, true)).toBe(1);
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

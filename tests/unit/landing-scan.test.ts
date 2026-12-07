import { describe, expect, it } from 'vitest';
import { LANDING_WINDOW_MS, LandingScan } from '../../server/src/pipeline/landing-scan';

describe('library scan after a download finishes (LandingScan)', () => {
  it('scans while a just-finished download has not landed, and stops once it is on the NAS', () => {
    const l = new LandingScan();
    expect(l.check('movie:1', { downloading: true, onNas: false }, 0)).toBe(false);
    expect(l.check('movie:1', { downloading: false, onNas: false }, 5_000)).toBe(true);
    expect(l.check('movie:1', { downloading: false, onNas: false }, 15_000)).toBe(true);
    expect(l.check('movie:1', { downloading: false, onNas: true }, 20_000)).toBe(false);
    expect(l.size).toBe(0);
  });

  it('an evicted title looked at later (title page, a re-request) no longer scans the library on every poll', () => {
    const l = new LandingScan();
    l.check('movie:1', { downloading: true, onNas: false }, 0);
    l.check('movie:1', { downloading: false, onNas: true }, 10_000); // landed
    // hours later the janitor evicted it; the page polls it again
    for (let t = 3_600_000; t < 3_600_000 + 120_000; t += 3_000) expect(l.check('movie:1', { downloading: false, onNas: false }, t)).toBe(false);
  });

  it('a download that never lands stops asking after the window', () => {
    const l = new LandingScan();
    l.check('tv:2', { downloading: true, onNas: false }, 0);
    expect(l.check('tv:2', { downloading: false, onNas: false }, LANDING_WINDOW_MS - 1)).toBe(true);
    expect(l.check('tv:2', { downloading: false, onNas: false }, LANDING_WINDOW_MS + 1)).toBe(false);
    expect(l.check('tv:2', { downloading: false, onNas: false }, LANDING_WINDOW_MS + 2)).toBe(false);
    expect(l.size).toBe(0);
  });

  it('a title never seen downloading never triggers it, and the map stays bounded', () => {
    const l = new LandingScan();
    expect(l.check('movie:9', { downloading: false, onNas: false }, 0)).toBe(false);
    for (let i = 0; i < 2_000; i++) l.check(`movie:${i}`, { downloading: true, onNas: false }, i);
    expect(l.size).toBeLessThanOrEqual(500);
  });
});

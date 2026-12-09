// Wasted-work audit (9 Dec 2026): guards for the fixes, so the same waste can't come back unnoticed.
import { describe, expect, it } from 'vitest';
import { clockMarks, clockRenders } from '../../web/src/player/clockTick';
import { voicePollMs } from '../../web/src/voice/voice';
import { DWELL_POLL_MS } from '../../web/src/components/focusDwell';
import { PROGRAMMES_TTL_MS, CHANNELS_TTL_MS } from '../../server/src/live/livetv';

describe('the web player clock while only the picture shows', () => {
  const segs = [{ startSec: 60, endSec: 90 }];
  const marks = clockMarks(segs, 3000, 2900);
  /** renders over `secs` of playback at 4 timeupdates a second */
  const renders = (from: number, secs: number, visible: boolean) => {
    let shown = from;
    let n = 0;
    for (let x = from + 0.25; x <= from + secs + 1e-9; x += 0.25) if (clockRenders(shown, x, visible, marks)) { shown = x; n++; }
    return n;
  };
  it('renders 4 a second while the controls show it, once a second while hidden', () => {
    expect(renders(10, 10, true)).toBe(40);
    expect(renders(10, 10, false)).toBe(10);
  });
  it('still renders at once when a skip segment starts or ends, the credits start, or a prepare-next mark passes', () => {
    expect(clockRenders(59.9, 60.05, false, marks)).toBe(true); // the skip button appears at the segment start
    expect(clockRenders(59.4, 59.6, false, marks)).toBe(false);
    expect(clockRenders(89.4, 89.6, false, marks)).toBe(true); // the skip button goes at endSec - 0.5
    expect(clockRenders(2899.9, 2899.95, false, marks)).toBe(false);
    expect(clockRenders(1499.6, 1500.1, false, marks)).toBe(true); // half-way
    expect(marks).toEqual(expect.arrayContaining([60, 89.5, 2900, 1500, 2700]));
  });
  it('without a credits marker the last-seconds rule of inCredits is the mark', () => {
    expect(clockMarks([], 600, undefined)).toContain(580);
  });
});

describe('idle polls', () => {
  it('a TV asks the voice queue every 4 s only while Alexa is on', () => {
    expect(voicePollMs(true)).toBe(4000);
    expect(voicePollMs(undefined)).toBe(4000);
    expect(voicePollMs(false)).toBeGreaterThanOrEqual(5 * 60_000);
  });
  it('the title page stops polling for focus after its first seconds', () => {
    expect(DWELL_POLL_MS).toBeLessThanOrEqual(10_000);
  });
});

describe('the Live guide cache', () => {
  it('keeps the programme query for its half-hour window and the channel list for minutes', () => {
    expect(PROGRAMMES_TTL_MS).toBeGreaterThanOrEqual(30 * 60_000);
    expect(CHANNELS_TTL_MS).toBeGreaterThanOrEqual(5 * 60_000);
  });
});

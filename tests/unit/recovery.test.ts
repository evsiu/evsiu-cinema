// Round 8 (8C) · player recovery policy (shared/player-recovery.ts)
import { describe, expect, it } from 'vitest';
import { backoffMs, clockRan, DEFAULT_RECOVERY, faultFromMediaError, faultFromStatus, healthyFrom, loadedAhead, RecoveryPolicy, shouldSeekAgain, shouldUnstick } from '../../shared/player-recovery';

describe('player recovery policy', () => {
  it('hls network errors: startLoad with backoff 3×, then a new session', () => {
    const p = new RecoveryPolicy('hls');
    const steps = [1, 2, 3, 4].map(() => p.decide({ kind: 'network', fatal: true }));
    expect(steps.map((s) => s.step)).toEqual(['startLoad', 'startLoad', 'startLoad', 'resession']);
    expect(steps.map((s) => s.delayMs)).toEqual([500, 1000, 2000, 500]);
  });

  it('expired stream link (401/403) and Jellyfin restart (404/410) go straight to a new session', () => {
    for (const status of [401, 403, 404, 410]) {
      const p = new RecoveryPolicy('hls');
      expect(p.decide({ kind: 'network', status, fatal: true }).step).toBe('resession');
    }
    expect(faultFromStatus(401)).toBe('auth');
    expect(faultFromStatus(404)).toBe('gone');
    expect(faultFromStatus(503)).toBeNull();
  });

  it('hls media errors: recoverMediaError, then swapAudioCodec, then a new session', () => {
    const p = new RecoveryPolicy('hls');
    expect([1, 2, 3].map(() => p.decide({ kind: 'media', fatal: true }).step)).toEqual(['recoverMedia', 'swapAudio', 'resession']);
  });

  it('non-fatal hls errors are left to hls.js', () => {
    expect(new RecoveryPolicy('hls').decide({ kind: 'network', fatal: false }).step).toBe('ignore');
  });

  it('direct play: every element error is a new session at the position; a stall too', () => {
    const p = new RecoveryPolicy('direct');
    expect(p.decide(faultFromMediaError(2)!).step).toBe('resession');
    expect(p.decide(faultFromMediaError(4)!).step).toBe('resession');
    expect(p.decide({ kind: 'stall' }).step).toBe('resession');
    expect(faultFromMediaError(1)).toBeNull();
  });

  it('hls stall: startLoad first, then a new session', () => {
    const p = new RecoveryPolicy('hls');
    expect(p.decide({ kind: 'stall' }).step).toBe('startLoad');
    expect(p.decide({ kind: 'stall' }).step).toBe('resession');
  });

  it('gives up after maxResessions without healthy playback; healthy() resets', () => {
    const p = new RecoveryPolicy('direct', { ...DEFAULT_RECOVERY, maxResessions: 3 });
    expect([1, 2, 3, 4].map(() => p.decide({ kind: 'network' }).step)).toEqual(['resession', 'resession', 'resession', 'give-up']);
    p.healthy();
    expect(p.decide({ kind: 'network' }).step).toBe('resession');
    // the count survives a protocol change (the page re-creates the policy with the count so far)
    const q = new RecoveryPolicy('hls', { ...DEFAULT_RECOVERY, maxResessions: 3 }, 3);
    expect(q.decide({ kind: 'auth', status: 401 }).step).toBe('give-up');
  });

  it('a film that runs ten seconds and stands still is not healthy: the counts are kept, and it is a repeated stall', () => {
    let since: number | null = null;
    let healthy = false;
    let moved = 0;
    for (let sec = 1; sec <= 30; sec++) {
      const step = sec <= 10 ? 1 : 0;
      if (step) moved = sec;
      since = healthyFrom(since, step, (sec - moved) * 1000, sec * 1000);
      if (since !== null && sec * 1000 - since > DEFAULT_RECOVERY.healthyMs) healthy = true;
    }
    expect(healthy).toBe(false);
    expect(since).toBeNull();
    // a second's wait for data does not start the count again; running on is healthy
    expect(healthyFrom(1000, 0, 1000, 9000)).toBe(1000);
    expect(healthyFrom(null, 1, 0, 9000)).toBe(9000);
    const p = new RecoveryPolicy('direct');
    p.decide({ kind: 'stall' });
    expect(p.stallsAgain).toBe(false);
    p.decide({ kind: 'stall' });
    expect(p.stallsAgain).toBe(true);
    p.healthy();
    expect(p.stallsAgain).toBe(false);
  });

  it('a weak line: ten seconds of film, a short wait, a real drop now and then: it plays to the end, as it always did', () => {
    const p = new RecoveryPolicy('direct');
    for (let drop = 0; drop < 20; drop++) {
      for (let sec = 0; sec < 200; sec++) p.ran(1);
      expect(p.decide({ kind: 'stall' }).step).toBe('resession');
      expect(p.resessionCount).toBe(1);
    }
    // but a session that stands still after ten seconds, every time, still runs out of tries; and jumps are not playback
    const q = new RecoveryPolicy('direct');
    const steps = Array.from({ length: 8 }, () => {
      for (let sec = 0; sec < 10; sec++) q.ran(1);
      q.ran(600);
      return q.decide({ kind: 'stall' }).step;
    });
    expect(steps.at(-1)).toBe('give-up');
  });

  it('long pause thresholds: 30 min for hls (transcode reaped), 4 h for direct', () => {
    expect(new RecoveryPolicy('hls').longPause(29 * 60_000)).toBe(false);
    expect(new RecoveryPolicy('hls').longPause(31 * 60_000)).toBe(true);
    expect(new RecoveryPolicy('direct').longPause(3 * 3600_000)).toBe(false);
    expect(new RecoveryPolicy('direct').longPause(5 * 3600_000)).toBe(true);
    expect(new RecoveryPolicy('hls').decide({ kind: 'long-pause' }).step).toBe('resession');
  });

  it('backoff is capped at 15 s', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(backoffMs)).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000]);
  });

  it('a film that stands still with everything loaded is unstuck after 4 s, twice, then left to the watchdog', () => {
    const o = { stillMs: 4_100, aheadSec: 30, seeking: false, tries: 0 };
    expect(shouldUnstick(o)).toBe(true);
    expect(shouldUnstick({ ...o, stillMs: 3_900 })).toBe(false);
    expect(shouldUnstick({ ...o, tries: 1 })).toBe(true);
    expect(shouldUnstick({ ...o, tries: 2, stillMs: 19_000 })).toBe(false);
    // waiting for the network, or for a jump that is still on its way: not stuck
    expect(shouldUnstick({ ...o, aheadSec: 1.2 })).toBe(false);
    expect(shouldUnstick({ ...o, seeking: true })).toBe(false);
  });

  it('a jump that never lands is asked again after 3, 6 and 12 s, and what is loaded counts from the clock to the first hole', () => {
    const asks = (waitedMs: number) => [0, 1, 2, 3].map((tries) => shouldSeekAgain({ waitedMs, tries }));
    expect(asks(2_900)).toEqual([false, false, false, false]);
    expect(asks(3_000)).toEqual([true, false, false, false]);
    expect(asks(12_000)).toEqual([true, true, true, false]);
    const film = (currentTime: number, ...r: [number, number][]) => loadedAhead({ currentTime, buffered: { length: r.length, start: (i) => r[i]![0], end: (i) => r[i]![1] } });
    expect(film(2, [0.08, 4], [6, 60])).toBe(2);
    expect(film(5, [0.08, 4], [6, 60])).toBe(0);
    expect(film(0, [0.08, 4])).toBe(4);
  });

  it('a clock that slips back a moment before it stops was still running; a jump was not', () => {
    expect(clockRan(1, false)).toBe(true);
    expect(clockRan(-0.06, true)).toBe(true);
    expect(clockRan(-0.06, false)).toBe(false);
    expect(clockRan(-10, true)).toBe(false);
    expect(clockRan(30, true)).toBe(false);
  });
});

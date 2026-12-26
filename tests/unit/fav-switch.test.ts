// the favourite star of a live channel: the last press wins, whatever order the saves and the re-read lists come back in
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FavSwitch, LIST_LAG_MS } from '../../web/src/components/favSwitch';

describe('FavSwitch', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const make = (saveMs = 50) => {
    const t = { on: false, sent: [] as boolean[], reads: 0, failed: 0 };
    const s = new FavSwitch(false, (v) => { t.on = v; });
    const press = (fail = false) => s.press(async (v) => { t.sent.push(v); await new Promise((r) => setTimeout(r, saveMs)); if (fail) throw new Error('no'); }, () => { t.reads++; }, () => { t.failed++; });
    return { s, t, press };
  };

  it('on, off, on ends on, with the list read after the first press landing after the second (CI, 26 Dec 2026)', async () => {
    const { s, t, press } = make();
    press();
    await vi.advanceTimersByTimeAsync(60); // saved: the lists are read again
    press();
    await vi.advanceTimersByTimeAsync(60);
    s.list(true); // the read of the first press, late
    expect(t.on).toBe(false);
    press();
    expect(t.on).toBe(true);
    await vi.advanceTimersByTimeAsync(60);
    s.list(false); // the second one's
    s.list(true); // the third one's
    await vi.advanceTimersByTimeAsync(LIST_LAG_MS + 1);
    expect(t).toMatchObject({ on: true, sent: [true, false, true], reads: 3 });
  });

  it('presses faster than a save send only the last wish', async () => {
    const { t, press } = make();
    press(); press(); press();
    await vi.advanceTimersByTimeAsync(200);
    expect(t).toMatchObject({ on: true, sent: [true], reads: 1 });
  });

  it('a change from another device is followed: at once when idle, after the wait when it came just after a press', async () => {
    const { s, t, press } = make();
    s.list(true);
    expect(t.on).toBe(true);
    press(); // off
    await vi.advanceTimersByTimeAsync(60);
    s.list(false);
    s.list(true); // the other device
    expect(t.on).toBe(false);
    await vi.advanceTimersByTimeAsync(LIST_LAG_MS + 1);
    expect(t.on).toBe(true);
  });

  it('a failed save puts the star back and says so', async () => {
    const { t, press } = make();
    press(true);
    expect(t.on).toBe(true);
    await vi.advanceTimersByTimeAsync(60);
    expect(t).toMatchObject({ on: false, failed: 1, reads: 0 });
  });
});

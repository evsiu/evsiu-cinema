import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWarmScheduler } from '../../shared/live/warm';

describe('createWarmScheduler', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const mk = () => {
    const sent: string[] = [];
    return { sent, w: createWarmScheduler((n) => sent.push(n), { restMs: 500, minGapMs: 2500, sameMs: 9000 }) };
  };

  it('sends only once the focus has rested, and only the last channel of a sweep', async () => {
    const { sent, w } = mk();
    w.rest('A');
    await vi.advanceTimersByTimeAsync(300);
    w.rest('B');
    await vi.advanceTimersByTimeAsync(300);
    w.rest('C');
    await vi.advanceTimersByTimeAsync(499);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(['C']);
  });
  it('moving to nothing cancels', async () => {
    const { sent, w } = mk();
    w.rest('A');
    w.rest(undefined);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
  });
  it('a second channel rests inside the minimum gap: it waits for the gap, it is not dropped', async () => {
    const { sent, w } = mk();
    w.rest('A');
    await vi.advanceTimersByTimeAsync(500);
    w.rest('B');
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(['A', 'B']);
  });
  it('the same channel is not sent again within its cooldown', async () => {
    const { sent, w } = mk();
    w.rest('A');
    await vi.advanceTimersByTimeAsync(500);
    w.rest('A');
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent).toEqual(['A']);
    await vi.advanceTimersByTimeAsync(5000);
    w.rest('A');
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual(['A', 'A']);
  });
  it('dispose cancels a pending send', async () => {
    const { sent, w } = mk();
    w.rest('A');
    w.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
  });
});

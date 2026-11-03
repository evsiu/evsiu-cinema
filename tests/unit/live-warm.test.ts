import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AHEAD_GAP_MS, AHEAD_WAVES_MS, aheadSchedule, createWarmScheduler, neighbourNames } from '../../shared/live/warm';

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

describe('the neighbours of the playing channel', () => {
  const list = ['A', 'B', 'C', 'D'].map((n) => ({ id: `id-${n}`, name: n }));
  it('channel up first, then down, wrapping around the lineup', () => {
    expect(neighbourNames(list, 'id-B')).toEqual(['C', 'A']);
    expect(neighbourNames(list, 'id-D')).toEqual(['A', 'C']);
    expect(neighbourNames(list, 'id-A')).toEqual(['B', 'D']);
  });
  it('nothing for a lineup of one, an unknown channel, or a lineup whose neighbours are the same channel', () => {
    expect(neighbourNames(list.slice(0, 1), 'id-A')).toEqual([]);
    expect(neighbourNames(list, 'nope')).toEqual([]);
    expect(neighbourNames([{ id: 'x', name: 'A' }, { id: 'y', name: 'A' }], 'x')).toEqual([]);
    expect(neighbourNames(list.slice(0, 2), 'id-A')).toEqual(['B']);
  });
  it('two waves, each channel of a wave a few seconds after the one before it', () => {
    const sch = aheadSchedule(['C', 'A']);
    expect(sch).toEqual([[AHEAD_WAVES_MS[0]!, 'C'], [AHEAD_WAVES_MS[0]! + AHEAD_GAP_MS, 'A'], [AHEAD_WAVES_MS[1]!, 'C'], [AHEAD_WAVES_MS[1]! + AHEAD_GAP_MS, 'A']]);
    expect(AHEAD_GAP_MS).toBeGreaterThanOrEqual(3000); // the server allows one ahead-warm per 3 s
    expect(aheadSchedule([])).toEqual([]);
  });
});

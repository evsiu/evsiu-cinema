import { describe, expect, it } from 'vitest';
import { PrepareTracker } from '../../server/src/pipeline/prepare-track';
import type { PrepareEvent } from '../../shared/types';

const ev = (step: PrepareEvent['step'], progress = 0.2, message: string = step): PrepareEvent => ({ step, progress, message });

describe('PrepareTracker', () => {
  it('keeps one clock across leaving and coming back', () => {
    let t = 1_000_000;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 20_000;
    expect(tr.observe('a', 'movie', ev('searching')).elapsedMs).toBe(20_000);
    t += 90_000; // the screen was closed for 90 s
    expect(tr.observe('a', 'movie', ev('found', 0.5)).elapsedMs).toBe(110_000);
  });
  it('never goes back: a retry that searches again keeps the furthest step, progress and wording', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    tr.observe('a', 'episode', ev('found', 0.6, 'Source found'));
    t += 5000;
    const back = tr.observe('a', 'episode', ev('searching', 0.18, 'Finding a source'));
    expect(back.step).toBe('found');
    expect(back.progress).toBe(0.6);
    expect(back.message).toBe('Source found');
    t += 5000;
    expect(tr.observe('a', 'episode', ev('library', 0.92)).step).toBe('library');
  });
  it('stamps skipped steps and reports when each was reached', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 8000;
    const r = tr.observe('a', 'movie', ev('mounted', 0.75));
    expect(r.reachedMs.searching).toBe(8000);
    expect(r.reachedMs.found).toBe(8000);
    expect(r.reachedMs.mounted).toBe(8000);
  });
  it('learns the typical time from finished preparations and uses the median', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    expect(tr.typical('movie')).toEqual({ sec: 75, from: 'default' });
    for (const d of [30, 40, 50]) {
      const k = `m${d}`;
      tr.start(k);
      t += d * 1000;
      tr.observe(k, 'movie', ev('ready', 1));
    }
    expect(tr.typical('movie')).toEqual({ sec: 40, from: 'history' });
  });
  it('time left counts down from the typical time and says nothing once past it', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 30_000;
    expect(tr.observe('a', 'episode', ev('searching')).etaSec).toBe(15);
    t += 60_000;
    expect(tr.observe('a', 'episode', ev('searching')).etaSec).toBeUndefined();
  });
  it('the arr’s own estimate wins when there is one; failed passes through and does not move the furthest step', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    expect(tr.observe('a', 'movie', { ...ev('found'), etaSec: 99 }).etaSec).toBe(99);
    expect(tr.observe('a', 'movie', ev('failed', 0, 'Unavailable')).step).toBe('failed');
    expect(tr.observe('a', 'movie', ev('searching')).step).toBe('found');
  });
  it('a record nobody asked about for 45 minutes is a new preparation', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    tr.observe('a', 'movie', ev('library', 0.9));
    t += 46 * 60_000;
    const r = tr.observe('a', 'movie', ev('searching'));
    expect(r.step).toBe('searching');
    expect(r.elapsedMs).toBe(0);
  });
});

describe('PrepareTracker: a request that has not started has no stale clock', () => {
  it('a status poll before the request must not become the start: start() resets the clock', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.observe('a', 'movie', ev('requested', 0.05)); // the title page asked about it; nothing was requested
    t += 184_000;
    tr.start('a'); // now the request goes out
    t += 2_000;
    const r = tr.observe('a', 'movie', ev('searching'));
    expect(r.elapsedMs).toBe(2_000);
    expect(r.reachedMs.requested).toBe(0);
  });
  it('a second start() while the first is still going keeps the clock (a double press)', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 10_000;
    tr.start('a');
    t += 1_000;
    expect(tr.observe('a', 'movie', ev('searching')).elapsedMs).toBe(11_000);
  });
  it('a finished one restarts from zero on the next request', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 30_000;
    tr.observe('a', 'movie', ev('ready', 1));
    t += 60_000;
    tr.start('a');
    t += 1_000;
    expect(tr.observe('a', 'movie', ev('requested', 0.05)).elapsedMs).toBe(1_000);
  });
  it('cancel forgets the clock', () => {
    let t = 0;
    const tr = new PrepareTracker(undefined, () => t);
    tr.start('a');
    t += 50_000;
    tr.forget('a');
    t += 1_000;
    expect(tr.observe('a', 'movie', ev('requested', 0.05)).elapsedMs).toBe(0);
  });
});

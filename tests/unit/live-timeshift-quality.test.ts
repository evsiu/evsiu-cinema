import { describe, expect, it } from 'vitest';
import { liveResumeTarget, pauseNote, pauseTimeLeft } from '../../web/src/player/liveTimeshift';
import { QualityGovernor } from '../../web/src/player/qualityGovernor';

describe('live pause (timeshift)', () => {
  const seek = { a: 100, b: 130 };
  it('resumes in place while the spot is inside the served window', () => {
    expect(liveResumeTarget(110, seek, [{ a: 100, b: 130 }])).toBeNull();
  });
  it('resumes in place when what we hold still joins the window, though the spot itself left it', () => {
    expect(liveResumeTarget(95, seek, [{ a: 90, b: 101 }])).toBeNull();
  });
  it('rejoins the live edge when the spot and everything we hold are behind the window (a gap would follow)', () => {
    expect(liveResumeTarget(80, seek, [{ a: 75, b: 92 }])).toBe(126);
    expect(liveResumeTarget(80, seek, [])).toBe(126);
  });
  it('does nothing without a seekable window', () => {
    expect(liveResumeTarget(80, null, [])).toBeNull();
  });
  it('counts down how long the paused spot stays resumable', () => {
    expect(pauseTimeLeft(110, seek, [{ a: 100, b: 130 }])).toBe(30);
    expect(pauseTimeLeft(105, seek, [{ a: 100, b: 106 }])).toBe(6);
    expect(pauseTimeLeft(105, null, [])).toBeNull();
  });
  it('words the note honestly', () => {
    expect(pauseNote(12, 20)).toBe('Paused, 12 s behind live');
    expect(pauseNote(12, 8)).toContain('about to expire');
    expect(pauseNote(75, null)).toBe('Paused, 1 min 15 s behind live');
    expect(pauseNote(40, 1)).toContain('rejoins live');
  });
});

describe('QualityGovernor', () => {
  it('steps down after two stalls inside the window, not after one', () => {
    const g = new QualityGovernor();
    expect(g.stall(1000, 3, 4)).toBeNull();
    expect(g.stall(10_000, 3, 4)).toEqual({ dir: 'down', cap: 2, level: 2 });
    expect(g.cap).toBe(2);
  });
  it('forgets stalls older than the window', () => {
    const g = new QualityGovernor();
    g.stall(0, 3, 4);
    expect(g.stall(60_000, 3, 4)).toBeNull();
  });
  it('cannot go below the lowest rendition and does nothing with a single rendition', () => {
    const g = new QualityGovernor();
    g.stall(0, 0, 3);
    expect(g.stall(1000, 0, 3)).toBeNull();
    const one = new QualityGovernor();
    one.stall(0, 0, 1);
    expect(one.stall(1000, 0, 1)).toBeNull();
    expect(one.cap).toBe(-1);
  });
  it('tries one level up after a clean stretch, uncapping at the top', () => {
    const g = new QualityGovernor();
    g.stall(0, 2, 3);
    g.stall(1000, 2, 3); // cap 1
    expect(g.healthy(30_000, 3)).toBeNull(); // too soon
    expect(g.healthy(100_000, 3)).toEqual({ dir: 'up', cap: -1, level: 2 });
    expect(g.cap).toBe(-1);
  });
  it('a stall soon after stepping up reverts at once and blocks going up for ten minutes', () => {
    const g = new QualityGovernor();
    g.stall(0, 3, 4);
    g.stall(1000, 3, 4); // cap 2
    const up = g.healthy(100_000, 4); // cap 3 -> -1 at top? levels-1 = 3 so uncapped
    expect(up?.dir).toBe('up');
    expect(g.stall(110_000, 3, 4)).toEqual({ dir: 'down', cap: 2, level: 2 }); // single stall is enough right after an upgrade
    expect(g.healthy(300_000, 4)).toBeNull(); // blocked
    expect(g.healthy(110_000 + 11 * 60_000, 4)?.dir).toBe('up');
  });
});

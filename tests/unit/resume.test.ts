import { describe, expect, it } from 'vitest';
import {
  activeSegment, formatClock, formatRuntime, progressFraction, progressReportDue, remainingLabel, resumeDecision, secToTicks, ticksToSec, trickplayTile,
} from '../../shared/resume';

describe('resume math', () => {
  it('ticks round-trip (10,000,000 per second)', () => {
    expect(secToTicks(1.5)).toBe(15_000_000);
    expect(ticksToSec(36_000_000_000)).toBe(3600);
    expect(ticksToSec(null)).toBe(0);
  });
  it('Jellyfin defaults: <5 % start, 5–90 % resume, ≥90 % played', () => {
    expect(resumeDecision(60, 6000)).toBe('start'); // 1 %
    expect(resumeDecision(600, 6000)).toBe('resume'); // 10 %
    expect(resumeDecision(5399, 6000)).toBe('resume');
    expect(resumeDecision(5400, 6000)).toBe('played'); // 90 %
  });
  it('short items (<300 s) never resume', () => {
    expect(resumeDecision(100, 200)).toBe('start');
    expect(resumeDecision(190, 200)).toBe('played');
  });
  it('custom thresholds', () => {
    expect(resumeDecision(30, 60, { minResumePct: 5, maxResumePct: 90, minResumeDurationSec: 10 })).toBe('resume');
  });
  it('zero / unknown duration → start', () => {
    expect(resumeDecision(10, 0)).toBe('start');
  });
  it('progress fraction is clamped', () => {
    expect(progressFraction(30, 60)).toBe(0.5);
    expect(progressFraction(90, 60)).toBe(1);
    expect(progressFraction(-1, 60)).toBe(0);
    expect(progressFraction(5, 0)).toBe(0);
  });
  it('formatting', () => {
    expect(formatClock(65)).toBe('1:05');
    expect(formatClock(3725)).toBe('1:02:05');
    expect(formatRuntime(134)).toBe('2h 14m');
    expect(formatRuntime(120)).toBe('2h');
    expect(formatRuntime(48)).toBe('48m');
    expect(remainingLabel(1800, 8040)).toBe('1h 44m left');
    expect(remainingLabel(59.9, 60)).toBe('Less than a minute left');
  });
  it('progress reports every 10 s', () => {
    expect(progressReportDue(null, 0)).toBe(true);
    expect(progressReportDue(0, 9_999)).toBe(false);
    expect(progressReportDue(0, 10_000)).toBe(true);
  });
  it('skip button segment detection', () => {
    const segs = [{ type: 'Intro', startSec: 4, endSec: 16 }, { type: 'Outro', startSec: 52, endSec: 60 }];
    expect(activeSegment(segs, 3)).toBeUndefined();
    expect(activeSegment(segs, 4)?.type).toBe('Intro');
    expect(activeSegment(segs, 15.6)).toBeUndefined(); // last half second: hide
    expect(activeSegment(segs, 55)?.type).toBe('Outro');
  });
  it('trickplay tile lookup (Jellyfin 10x10 sheets)', () => {
    const tp = { intervalSec: 10, tileCols: 10, tileRows: 10, count: 250 };
    expect(trickplayTile(0, tp)).toEqual({ sheet: 0, col: 0, row: 0 });
    expect(trickplayTile(125, tp)).toEqual({ sheet: 0, col: 2, row: 1 });
    expect(trickplayTile(1005, tp)).toEqual({ sheet: 1, col: 0, row: 0 });
    expect(trickplayTile(99999, tp)).toEqual({ sheet: 2, col: 9, row: 4 }); // clamped to last tile (249)
  });
});

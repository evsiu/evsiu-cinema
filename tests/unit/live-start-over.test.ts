import { describe, expect, it } from 'vitest';
import { behindLabel, liveSpan, liveTolerance, mergeProgrammes, positionOfTime, programmeAt, programmeOnScreen, startOverTarget, timeOfPosition, type ClockedPiece } from '../../web/src/player/liveTimeshift';

// ESPN as measured from Edison's PC on 15 Dec 2026 05:02Z: 10 s pieces, the first at media time 0.03, its clock 04:59:52Z;
// seekable 0..210.2, hls.js liveSyncPosition 155.6 (five pieces behind the newest).
const T0 = Date.parse('2026-12-15T04:59:52Z');
const espn: ClockedPiece[] = Array.from({ length: 21 }, (_, i) => ({ start: 0.03 + i * 10.01, duration: 10.01, programDateTime: T0 + i * 10_010 }));

describe('live Start from beginning / Watch live (web/src/player/liveTimeshift.ts)', () => {
  it('the window starts just inside the first piece (a seek to its exact start loaded nothing and sat loading) and ends where the player plays live', () => {
    const w = liveSpan({ a: 0, b: 210.2 }, 0.03, 155.6)!;
    expect(w.a).toBeGreaterThan(0.03);
    expect(w.a).toBeLessThan(0.5);
    expect(w.b).toBe(155.6);
    // Safari (no hls.js): its own seekable end is already the safe live position
    expect(liveSpan({ a: 0, b: 210.2 }, null, null)!.b).toBeCloseTo(209.7, 1);
    expect(liveSpan(null, null, null)).toBeNull();
  });

  it('right after joining nothing says "behind live"; a piece and a bit behind is still live', () => {
    const tol = liveTolerance(11);
    expect(tol).toBeGreaterThanOrEqual(14);
    expect(behindLabel(155.6 - 155.6, tol)).toBe('');
    expect(behindLabel(13, tol)).toBe(''); // the live position just stepped a piece ahead
    expect(behindLabel(49, tol)).toBe('−0:49');
    expect(liveTolerance(undefined)).toBe(9);
    expect(liveTolerance(2)).toBe(8);
  });

  it('a wall-clock moment maps to the media timeline by the pieces\' own clocks', () => {
    expect(positionOfTime(T0, espn)).toBeCloseTo(0.03, 2);
    expect(positionOfTime(T0 + 25_000, espn)).toBeCloseTo(0.03 + 25, 1);
    expect(positionOfTime(T0 - 1000, espn)).toBeNull(); // before what is kept
    expect(positionOfTime(T0 + 3_600_000, espn)).toBeNull();
    expect(positionOfTime(T0, [{ start: 0, duration: 10 }])).toBeNull(); // no clocks
  });

  it('Start from beginning goes to the programme\'s real start when it is kept, and is not offered when it is not', () => {
    const win = liveSpan({ a: 0, b: 210.2 }, 0.03, 155.6);
    // a game that kicked off 30 s after the first kept piece: exactly there
    const so = startOverTarget(T0 + 30_000, win, 150, { pieces: espn });
    expect(so!.to).toBeCloseTo(30.03, 1);
    // SportsCenter began at 04:30, long before anything was kept: no button (it used to jump to a random earlier moment)
    expect(startOverTarget(Date.parse('2026-12-15T04:30:00Z'), win, 150, { pieces: espn })).toBeNull();
    // already there
    expect(startOverTarget(T0 + 30_000, win, 31, { pieces: espn })).toBeNull();
    // Safari: the stream's start clock
    expect(startOverTarget(T0 + 30_000, { a: 0.3, b: 200 }, 150, { startDateMs: T0 })!.to).toBeCloseTo(30, 1);
    // no clock at all: not offered (a wall-clock guess against "live" lands a latency late)
    expect(startOverTarget(T0 + 30_000, win, 150, {})).toBeNull();
  });

  it('the bar names the show the PICTURE shows, across the 10:30 PM change (15 Dec: it kept SportsCenter after it ended, Start from beginning went away)', () => {
    const sc = { id: 'sc', title: 'SportsCenter', start: '2026-12-15T04:30:00Z', end: '2026-12-15T05:30:00Z' };
    const nx = { id: 'nx', title: 'NFL Live', start: '2026-12-15T05:30:00Z', end: '2026-12-15T06:00:00Z' };
    const later = { id: 'l', title: 'Later', start: '2026-12-15T06:00:00Z', end: '2026-12-15T07:00:00Z' };
    const progs = [nx, sc, later];
    // the picture's clock at a position, from the pieces
    expect(timeOfPosition(5.03, espn)).toBeCloseTo(T0 + 5_000, -1);
    expect(timeOfPosition(-1, espn)).toBeNull();
    // a minute behind live at 05:30:20 wall: the picture is still in SportsCenter
    expect(programmeAt(progs, Date.parse('2026-12-15T05:29:25Z'))).toEqual({ now: sc, next: nx });
    expect(programmeAt(progs, Date.parse('2026-12-15T05:30:05Z'))).toEqual({ now: nx, next: later });
    expect(programmeAt([], Date.now())).toEqual({});
    // tuned at 05:30:06, picture 20 s behind, the show before not listed: the one that is on, not an empty bar
    const tuned = (t: string, list = [nx, later]) => programmeOnScreen(list, Date.parse(t), nx);
    expect(tuned('2026-12-15T05:29:46Z')).toEqual({ now: nx, next: later });
    expect(tuned('2026-12-15T05:29:46Z', progs)).toEqual({ now: sc, next: nx });
    // rewound well into the show before, or a real gap in the guide: nothing is made up
    expect(tuned('2026-12-15T05:20:00Z')).toEqual({ next: nx });
    expect(programmeOnScreen([nx, later], Date.parse('2026-12-15T05:29:46Z'), undefined)).toEqual({ next: nx });
    // Start from beginning for the new show, kept from 05:14:26: its start is inside the window
    const ws = Date.parse('2026-12-15T05:14:26Z');
    const kept: ClockedPiece[] = Array.from({ length: 120 }, (_, i) => ({ start: 0.03 + i * 10, duration: 10, programDateTime: ws + i * 10_000 }));
    const so = startOverTarget(Date.parse(nx.start), { a: 0.33, b: 1060 }, 1065, { pieces: kept })!;
    expect(timeOfPosition(so.to, kept)).toBe(Date.parse(nx.start));
    // measured 06:30Z: a fresh copy plays ahead of hls.js's sync point; the change at 748 s is behind the viewer (768) but past sync (723)
    const ws2 = Date.parse('2026-12-15T06:17:30Z');
    const fresh: ClockedPiece[] = Array.from({ length: 80 }, (_, i) => ({ start: i * 10, duration: 10, programDateTime: ws2 + i * 10_000 }));
    const at630 = startOverTarget(Date.parse('2026-12-15T06:30:00Z'), { a: 0.3, b: 723.7 }, 768.6, { pieces: fresh });
    expect(at630?.to).toBe(750);
  });

  it('a fresher listing replaces a re-scheduled programme; long-ended ones drop', () => {
    const now = Date.parse('2026-12-15T05:31:00Z');
    const old = { id: 'a', title: 'Old slot', start: '2026-12-15T05:30:00Z', end: '2026-12-15T06:00:00Z' };
    const moved = { id: 'b', title: 'Overtime', start: '2026-12-15T05:15:00Z', end: '2026-12-15T05:45:00Z' };
    const ancient = { id: 'c', title: 'Morning', start: '2026-12-14T08:00:00Z', end: '2026-12-14T09:00:00Z' };
    expect(mergeProgrammes([old, ancient], [moved], now)).toEqual([moved]);
  });
});

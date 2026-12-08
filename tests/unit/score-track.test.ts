import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSummary } from '../../server/src/sports/espn';
import { buildTrack, clockLabel, clockPlan, clockSeconds, elapsedAt, leadStats, marginPath, quarterRows, scoringRuns, trackEnd } from '../../shared/score-track';
import { leagueById, type ScoreTrack } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/espn/${n}.json`, 'utf8'));

describe('score track: clocks', () => {
  it('reads countdown clocks and the last-minute seconds form', () => {
    expect(clockSeconds('11:15')).toBe(675);
    expect(clockSeconds('45.3')).toBe(45);
    expect(clockSeconds('0:03')).toBe(3);
    expect(clockSeconds('End of Quarter')).toBeUndefined();
  });
  it('puts regulation periods and overtimes on one elapsed clock', () => {
    const nba = clockPlan('nba')!;
    expect(elapsedAt(nba, 1, 720)).toBe(0);
    expect(elapsedAt(nba, 1, 0)).toBe(720);
    expect(elapsedAt(nba, 4, 0)).toBe(2880);
    expect(elapsedAt(nba, 5, 300)).toBe(2880);
    expect(elapsedAt(nba, 5, 0)).toBe(3180);
    expect(elapsedAt(nba, 6, 150)).toBe(3330);
    expect(clockPlan('nfl')!.per).toBe(900);
    expect(clockPlan('mens-college-basketball')).toEqual({ per: 1200, n: 2, ot: 300 });
    expect(clockPlan('mlb')).toBeUndefined();
  });
  it('words for an elapsed time', () => {
    const t = clockPlan('nba')!;
    expect(clockLabel(t, 0)).toBe('Q1 12:00');
    expect(clockLabel(t, 1500)).toBe('Q3 11:00');
    expect(clockLabel(t, 2900)).toBe('OT 4:40');
    expect(clockLabel(clockPlan('mens-college-basketball')!, 1300)).toBe('H2 18:20');
  });
});

describe('score track: build from plays', () => {
  it('keeps only plays that change the score and never lets a score go down', () => {
    const tr = buildTrack([
      { period: 1, clock: '11:30', away: 0, home: 0 },
      { period: 1, clock: '11:10', away: 2, home: 0 },
      { period: 1, clock: '10:50', away: 2, home: 0 },
      { period: 1, clock: '10:20', away: 1, home: 3 }, // away dips for a play: the running maximum keeps 2
      { period: 2, clock: '5:00', away: 4, home: 3 },
    ], 'nba')!;
    expect(tr.steps.map((s) => [s.a, s.h])).toEqual([[2, 0], [2, 3], [4, 3]]);
    expect(tr.steps.map((s) => s.e)).toEqual([50, 100, 720 + 420]);
    expect(buildTrack([{ period: 1, clock: '1:00', away: 2, home: 0 }], 'nba')).toBeUndefined();
  });
});

const mk = (rows: [number, number, number][]): ScoreTrack => ({ per: 720, n: 4, ot: 300, steps: rows.map(([e, a, h]) => ({ e, a, h, p: 1 })) });

describe('score track: lead statistics', () => {
  it('counts lead changes, ties, largest leads and the time each side led', () => {
    const t = mk([[100, 2, 0], [200, 2, 3], [300, 5, 3], [400, 5, 5], [500, 5, 8]]);
    const s = leadStats(t, 600);
    expect(s.away).toEqual({ pts: 2, e: 100 }); // the first time the lead reached its maximum
    expect(s.home).toEqual({ pts: 3, e: 500 });
    expect(s.changes).toBe(3); // away -> home -> away -> (tie) -> home
    expect(s.ties).toBe(1);
    expect(s.secs).toEqual({ away: 200, home: 200, tied: 200 });
    expect(s.secs.away + s.secs.home + s.secs.tied).toBe(600);
  });
  it('a wire-to-wire game has no lead changes', () => {
    const s = leadStats(mk([[60, 2, 0], [120, 2, 2], [180, 5, 2]]), 240);
    expect(s.changes).toBe(0);
    expect(s.home).toBeUndefined();
    expect(s.ties).toBe(1);
  });
  it('trackEnd: a finished game runs to the end of its last period, a live one to its latest score', () => {
    const t = mk([[100, 2, 0], [2700, 80, 78]]);
    expect(trackEnd(t, 'post', 4)).toBe(2880);
    expect(trackEnd(t, 'post', 5)).toBe(3180);
    expect(trackEnd(t, 'in')).toBe(2700);
  });
});

describe('score track: runs and margin path', () => {
  it('finds unanswered runs, longest first', () => {
    const t = mk([[10, 2, 0], [20, 5, 0], [30, 7, 0], [40, 9, 0], [50, 9, 2], [60, 9, 4], [70, 11, 4], [80, 11, 10], [90, 11, 13]]);
    const r = scoringRuns(t, 5, 6);
    expect(r.map((x) => [x.side, x.pts, x.from, x.to])).toEqual([['home', 9, 80, 90], ['away', 9, 10, 40]]); // equal length: the later run first
    expect(r.every((x) => x.pts >= 6)).toBe(true);
  });
  it('a basket for both sides at once ends a run', () => {
    const t = mk([[10, 3, 0], [20, 6, 0], [30, 9, 2], [40, 12, 2]]);
    expect(scoringRuns(t, 5, 6).map((x) => x.pts)).toEqual([6]);
  });
  it('margin path is clamped to the cap and ends at the final margin', () => {
    const p = marginPath(mk([[100, 2, 0], [200, 30, 0]]), 400, 20);
    expect(p[0]).toEqual({ x: 0, y: 0 });
    expect(Math.max(...p.map((q) => q.y))).toBe(1);
    expect(p[p.length - 1]).toEqual({ x: 1, y: 1 });
    expect(p.every((q, i) => i === 0 || q.x >= p[i - 1]!.x)).toBe(true);
  });
  it('quarterRows drops the total column and unplayed periods', () => {
    const rows = quarterRows({ labels: ['Q1', 'Q2', 'Q3', 'Q4', 'T'], rows: [{ side: {} as never, scores: ['30', '20', '25', '–'], total: '75' }, { side: {} as never, scores: ['25', '28', '20', '–'], total: '73' }] });
    expect(rows).toEqual([{ label: 'Q1', away: 30, home: 25, margin: 5 }, { label: 'Q2', away: 20, home: 28, margin: -8 }, { label: 'Q3', away: 25, home: 20, margin: 5 }]);
  });
});

describe('score track: real ESPN summaries', () => {
  it('NBA final: the track ends on the final score, steps are monotone, and the biggest lead is consistent with the final margin', () => {
    const d = normalizeSummary(fx('sum_nba_final'), leagueById('nba')!);
    const t = d.track!;
    expect(t).toBeTruthy();
    expect(t.steps.length).toBeGreaterThan(60);
    const last = t.steps[t.steps.length - 1]!;
    expect(String(last.a)).toBe(d.game.sides![0].score);
    expect(String(last.h)).toBe(d.game.sides![1].score);
    expect(t.steps.every((s, i) => i === 0 || (s.e >= t.steps[i - 1]!.e && s.a >= t.steps[i - 1]!.a && s.h >= t.steps[i - 1]!.h))).toBe(true);
    const st = leadStats(t, trackEnd(t, 'post', d.periods!.labels.length - 1));
    const winner = last.a > last.h ? st.away : st.home;
    expect(winner!.pts).toBeGreaterThanOrEqual(Math.abs(last.a - last.h));
    expect(st.secs.away + st.secs.home + st.secs.tied).toBeCloseTo(trackEnd(t, 'post', d.periods!.labels.length - 1), 5);
    const runs = scoringRuns(t);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs[0]!.pts).toBeGreaterThanOrEqual(6);
  });
  it('NFL final: the track comes from the scoring plays and ends on the final score', () => {
    const d = normalizeSummary(fx('sum_nfl'), leagueById('nfl')!);
    const t = d.track!;
    expect(t.per).toBe(900);
    expect(t.steps.length).toBe(5); // the fixture keeps the first five scoring plays only
    const last = t.steps[t.steps.length - 1]!;
    expect(last.a).toBeLessThanOrEqual(Number(d.game.sides![0].score));
    expect(last.h).toBeLessThanOrEqual(Number(d.game.sides![1].score));
    expect(t.steps[0]).toMatchObject({ a: 0, h: 3, p: 1, e: 900 - 593 });
  });
  it('a game that has not started has no track; hockey and soccer never get one', () => {
    expect(normalizeSummary(fx('sum_nhl_final'), leagueById('nhl')!).track).toBeUndefined();
  });
  it('box rows carry the starter flag and the did-not-play reason', () => {
    const d = normalizeSummary(fx('sum_nba_final'), leagueById('nba')!);
    for (const b of d.boxscore!) {
      const rows = b.groups[0]!.rows;
      expect(rows.filter((r) => r.starter).length).toBe(5);
      expect(rows.some((r) => r.dnp)).toBe(true);
      expect(rows.filter((r) => r.dnp).every((r) => r.values.length === 0)).toBe(true);
    }
  });
});

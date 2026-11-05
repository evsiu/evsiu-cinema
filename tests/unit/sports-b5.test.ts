import { describe, expect, it } from 'vitest';
import { clockMinute, matchRail, moveRows, periodNoun, railPos } from '../../shared/sports-b5';
import type { GameOdds } from '../../shared/odds';
import type { TimelineItem } from '../../shared/sports';

const t = (o: Partial<TimelineItem> & { id: string; clock: string; text: string }): TimelineItem => ({ ...o }) as TimelineItem;

describe('clockMinute', () => {
  it('reads plain, stoppage and bare minutes', () => {
    expect(clockMinute("11'")).toBe(11);
    expect(clockMinute("45'+2'")).toBe(47);
    expect(clockMinute("90'+4'")).toBe(94);
    expect(clockMinute('45+2')).toBe(47);
  });
  it('is undefined with no minute', () => {
    expect(clockMinute('HT')).toBeUndefined();
    expect(clockMinute('')).toBeUndefined();
  });
});

describe('matchRail', () => {
  it('is undefined for nothing or for events without a side', () => {
    expect(matchRail(undefined)).toBeUndefined();
    expect(matchRail([])).toBeUndefined();
    expect(matchRail([t({ id: '1', clock: "5'", text: 'Goal', scoring: true })])).toBeUndefined();
  });
  it('keeps goals, cards and tries in order, drops substitutions', () => {
    const r = matchRail([
      t({ id: 'b', clock: "60'", text: 'Yellow card', kind: 'yellow', side: 'away' }),
      t({ id: 'a', clock: "10'", text: 'Goal', scoring: true, side: 'home' }),
      t({ id: 's', clock: "70'", text: 'Substitution', side: 'home' }),
      t({ id: 'c', clock: "75'", text: 'Try converted', scoring: true, side: 'away' }),
    ])!;
    expect(r.events.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(r.events.map((e) => e.kind)).toEqual(['goal', 'yellow', 'try']);
    expect(r.length).toBe(90);
    expect(r.half).toBe(45);
  });
  it('lengthens the rail for stoppage and extra time', () => {
    expect(matchRail([t({ id: '1', clock: "90'+4'", text: 'Goal', scoring: true, side: 'home' })])!.length).toBe(105);
    expect(matchRail([t({ id: '1', clock: "118'", text: 'Goal', scoring: true, side: 'home' })])!.length).toBe(120);
  });
});

describe('railPos', () => {
  it('keeps marks off the edge', () => {
    expect(railPos(0, 90)).toBeCloseTo(0.015);
    expect(railPos(90, 90)).toBeCloseTo(0.985);
    expect(railPos(45, 90)).toBeCloseTo(0.5);
  });
});

describe('moveRows', () => {
  const odds = (mv: GameOdds['movement']): GameOdds => ({ movement: mv }) as GameOdds;
  it('is empty with no movement', () => {
    expect(moveRows(undefined, 'H', 'A')).toEqual([]);
    expect(moveRows(odds(undefined), 'H', 'A')).toEqual([]);
  });
  it('reads a falling spread as the home side favoured by more', () => {
    const r = moveRows(odds({ spread: { open: -3, now: -4.5 } } as GameOdds['movement']), 'HOM', 'AWY');
    expect(r).toHaveLength(1);
    expect(r[0]!.delta).toBeCloseTo(-1.5);
    expect(r[0]!.word).toBe('HOM favoured by more');
    expect(r[0]!.from).toBeGreaterThanOrEqual(0);
    expect(r[0]!.to).toBeLessThanOrEqual(1);
  });
  it('reads a total and a moneyline', () => {
    const r = moveRows(odds({ total: { open: 210, now: 214 }, moneyline: { open: { home: 150, away: -170 }, now: { home: 120, away: -140 } } } as GameOdds['movement']), 'HOM', 'AWY');
    expect(r.map((x) => x.key)).toEqual(['total', 'moneyline']);
    expect(r[0]!.word).toBe('Higher scoring expected');
    expect(r[1]!.deltaText).toBe('Shorter');
    expect(r[1]!.word).toBe('HOM more fancied');
  });
});

describe('periodNoun', () => {
  it('names the period per sport', () => {
    expect(periodNoun('baseball').unit).toBe('Inning');
    expect(periodNoun('hockey').unit).toBe('Period');
    expect(periodNoun('soccer').unit).toBe('Half');
    expect(periodNoun('rugby-league').unit).toBe('Half');
    expect(periodNoun('basketball').unit).toBe('Period');
  });
});

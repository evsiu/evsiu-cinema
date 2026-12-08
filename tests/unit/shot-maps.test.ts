import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSummary } from '../../server/src/sports/espn';
import { leagueById } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/espn/${n}.json`, 'utf8'));

describe('shot maps from ESPN play coordinates (measured events only)', () => {
  it('NHL: real shots only, the away side always attacks the right goal and home the left', () => {
    const d = normalizeSummary(fx('sum_nhl_shots'), leagueById('nhl')!);
    const s = d.shots!;
    expect(s.kind).toBe('hockey');
    expect(s.points.length).toBeGreaterThan(40);
    expect(new Set(s.points.map((p) => p.result))).toEqual(new Set(['goal', 'save', 'miss', 'block']));
    expect(s.points.filter((p) => p.result === 'goal').length).toBe(s.points.filter((p) => p.made).length);
    const med = (side: 'away' | 'home') => { const xs = s.points.filter((p) => p.side === side && p.result !== 'block').map((p) => p.x).sort((a, b) => a - b); return xs[Math.floor(xs.length / 2)]!; };
    expect(med('away')).toBeGreaterThan(40);
    expect(med('home')).toBeLessThan(-40);
    for (const p of s.points) { expect(Math.abs(p.x)).toBeLessThanOrEqual(100); expect(Math.abs(p.y)).toBeLessThanOrEqual(43); }
  });
  it('NBA: field-goal attempts with feet from the basket line, free throws and heaves left out', () => {
    const d = normalizeSummary(fx('sum_nba_shots'), leagueById('nba')!);
    const s = d.shots!;
    expect(s.kind).toBe('basketball');
    expect(s.points.length).toBeGreaterThan(60);
    expect(s.points.some((p) => p.made)).toBe(true);
    expect(s.points.some((p) => !p.made)).toBe(true);
    expect(s.points.every((p) => p.x >= 0 && p.x <= 50 && p.y >= 0 && p.y <= 60)).toBe(true);
    expect(s.points.some((p) => /free throw/i.test(p.text))).toBe(false);
    expect(s.points.every((p) => p.value === 2 || p.value === 3)).toBe(true);
  });
  it('a sport without coordinates has no shot map', () => {
    expect(normalizeSummary(fx('sum_soccer'), leagueById('eng.1')!).shots).toBeUndefined();
  });
});

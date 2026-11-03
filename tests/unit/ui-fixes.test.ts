import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockStandings } from '../../web/src/data/mock/sportsHub';
import { PREPARE_START_TTL_MS, clearPrepareStart, prepareStartedAt } from '../../web/src/data/store';

describe('mock standings are ordered by the column the table shows', () => {
  it('NBA / MLB / NFL groups are sorted by Pct, highest first, and ranked 1..n', () => {
    for (const id of ['nba', 'mlb', 'nfl']) {
      const st = mockStandings(id);
      expect(st.groups.length).toBeGreaterThan(0);
      for (const g of st.groups) {
        const pct = g.rows.map((r) => Number(r.values.winPercent));
        for (let i = 1; i < pct.length; i++) expect(pct[i]!, `${id} ${g.name} row ${i}`).toBeLessThanOrEqual(pct[i - 1]!);
        expect(g.rows.map((r) => r.rank)).toEqual(g.rows.map((_, i) => i + 1));
      }
    }
  });
  it('soccer and hockey groups are sorted by points', () => {
    for (const id of ['eng.1', 'nhl']) {
      for (const g of mockStandings(id).groups) {
        const pts = g.rows.map((r) => Number(r.values.points));
        for (let i = 1; i < pts.length; i++) expect(pts[i]!, `${id} row ${i}`).toBeLessThanOrEqual(pts[i - 1]!);
      }
    }
  });
});

describe('the Preparing clock survives leaving the screen', () => {
  const mem = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  const had = g.localStorage;
  beforeEach(() => {
    mem.clear();
    g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  });
  afterEach(() => { g.localStorage = had; });
  it('returns the first start time again on re-entry, per title / episode', () => {
    expect(prepareStartedAt('t1:', 1_000)).toBe(1_000);
    expect(prepareStartedAt('t1:', 61_000)).toBe(1_000); // came back a minute later: same clock
    expect(prepareStartedAt('t1:S1 · E2', 61_000)).toBe(61_000); // another episode: its own clock
  });
  it('forgets a start time after the expiry, and when cleared', () => {
    prepareStartedAt('t1:', 1_000);
    expect(prepareStartedAt('t1:', 1_000 + PREPARE_START_TTL_MS + 1)).toBe(1_000 + PREPARE_START_TTL_MS + 1);
    prepareStartedAt('t2:', 5_000);
    clearPrepareStart('t2:');
    expect(prepareStartedAt('t2:', 9_000)).toBe(9_000);
  });
  it('still works (a fresh start each time) with no storage', () => {
    g.localStorage = undefined;
    expect(prepareStartedAt('t3:', 7_000)).toBe(7_000);
  });
});

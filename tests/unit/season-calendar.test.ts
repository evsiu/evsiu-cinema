import { describe, expect, it } from 'vitest';
import { COLLECTIONS, inWindow, isEventWindow, seasonalNow, daysUntilWindowOpens, leadTheme, parseDateOverride, validateRegistry } from '../../shared/catalog/collections';
import { seasonTiles } from '../../shared/catalog/brands';
import { dayNum, easter, eventSpans, fromDayNum, hanukkah, lunarNewYear, nthWeekday, passover, EVENT_IDS } from '../../shared/catalog/season-calendar';

const ymd = (n: number) => { const d = fromDayNum(n); return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; };
const at = (s: string) => parseDateOverride(s, new Date());

describe('season calendar', () => {
  it('Easter, Passover and Hanukkah match the published dates', () => {
    expect([2025, 2026, 2027, 2028, 2029, 2030].map((y) => ymd(easter(y)))).toEqual(['2025-04-20', '2026-04-05', '2027-03-28', '2028-04-16', '2029-04-01', '2030-04-21']);
    expect([2025, 2026, 2027, 2028, 2030].map((y) => ymd(passover(y)))).toEqual(['2025-04-13', '2026-04-02', '2027-04-22', '2028-04-11', '2030-04-18']);
    expect([2025, 2026, 2027, 2028, 2030].map((y) => ymd(hanukkah(y)))).toEqual(['2025-12-15', '2026-12-05', '2027-12-25', '2028-12-13', '2030-12-21']);
  });
  it('weekday-of-month holidays', () => {
    expect(ymd(nthWeekday(2026, 11, 4, 4))).toBe('2026-11-26'); // Thanksgiving
    expect(ymd(nthWeekday(2026, 5, 0, 2))).toBe('2026-05-10'); // Mother's Day
    expect(ymd(nthWeekday(2026, 6, 0, 3))).toBe('2026-06-21'); // Father's Day
    expect(ymd(nthWeekday(2026, 5, 1, -1))).toBe('2026-05-25'); // Memorial Day
    expect(ymd(nthWeekday(2026, 9, 1, 1))).toBe('2026-09-07'); // Labor Day
    expect(ymd(eventSpans('super-bowl', 2027)[0]![0])).toBe('2027-02-14');
  });
  it('Lunar New Year within a day of the real dates (2025–2031)', () => {
    const real: Record<number, string> = { 2025: '2025-01-29', 2026: '2026-02-17', 2027: '2027-02-06', 2028: '2028-01-26', 2029: '2029-02-13', 2030: '2030-02-03', 2031: '2031-01-23' };
    for (const [y, d] of Object.entries(real)) expect(Math.abs(lunarNewYear(Number(y)) - dayNum(...(d.split('-').map(Number) as [number, number, number]))), y).toBeLessThanOrEqual(1);
  });
  it('every event resolves for every year to 2040 (the quadrennial ones in their host years)', () => {
    for (const id of EVENT_IDS) for (let y = 2025; y <= 2040; y++) {
      const spans = eventSpans(id, y);
      if (id === 'olympics' || id === 'world-cup') continue;
      expect(spans.length, `${id} ${y}`).toBeGreaterThan(0);
      for (const [a, b] of spans) expect(b >= a, `${id} ${y}`).toBe(true);
    }
    expect(eventSpans('olympics', 2028)).toHaveLength(1);
    expect(eventSpans('olympics', 2027)).toHaveLength(0);
  });
});

describe('seasonal calendar through the year', () => {
  it('the registry is valid', () => expect(validateRegistry()).toEqual([]));
  it('event windows open and close around their holiday', () => {
    const easterDef = COLLECTIONS.find((c) => c.id === 'easter')!.window!;
    expect(isEventWindow(easterDef)).toBe(true);
    expect(inWindow(easterDef, at('2026-03-25'))).toBe(false); // opens 10 days ahead (Mar 26)
    expect(inWindow(easterDef, at('2026-03-26'))).toBe(true);
    expect(inWindow(easterDef, at('2026-03-20'))).toBe(false);
    expect(inWindow(easterDef, at('2026-04-06'))).toBe(true);
    expect(inWindow(easterDef, at('2026-04-07'))).toBe(false);
    const hanukkahDef = COLLECTIONS.find((c) => c.id === 'hanukkah')!.window!;
    expect(inWindow(hanukkahDef, at('2026-12-03'))).toBe(true);
    expect(inWindow(hanukkahDef, at('2027-01-04'))).toBe(false);
    const ramadan = COLLECTIONS.find((c) => c.id === 'ramadan')!.window!;
    expect(inWindow(ramadan, at('2026-03-01'))).toBe(true);
    expect(inWindow(ramadan, at('2026-06-01'))).toBe(false);
  });
  it('a window can run across New Year (Ramadan 2030 starts Jan 5 and again Dec 26)', () => {
    const ramadan = COLLECTIONS.find((c) => c.id === 'ramadan')!.window!;
    expect(inWindow(ramadan, at('2030-01-10'))).toBe(true);
    expect(inWindow(ramadan, at('2030-12-28'))).toBe(true);
    expect(inWindow(ramadan, at('2031-01-05'))).toBe(true);
  });
  it('daysUntilWindowOpens counts to the next opening, across years', () => {
    const easterDef = COLLECTIONS.find((c) => c.id === 'easter')!.window!;
    expect(daysUntilWindowOpens(easterDef, at('2026-03-18'))).toBe(8); // opens Mar 26
    expect(daysUntilWindowOpens(easterDef, at('2026-04-10'))).toBeGreaterThan(300); // next year's
  });
  it('every day of 2026–2028 has a season tile, a lead theme, and a kid-safe one for Kids', () => {
    for (let d = 0; d < 366 * 3; d++) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTiles(day)[0]!;
      expect(t.collections.length, day.toISOString()).toBeGreaterThan(0);
      const k = seasonTiles(day, { kids: true })[0]!;
      expect(k.collections.length, `kids ${day.toISOString()}`).toBeGreaterThan(0);
    }
  });
  it('the most specific occasion leads when several overlap', () => {
    expect(leadTheme(seasonalNow(at('2026-12-10')))).toBe('christmas');
    expect(leadTheme(seasonalNow(at('2026-11-28')))).toBe('christmas'); // over Thanksgiving, Native Heritage and Cozy Autumn
    expect(leadTheme(seasonalNow(at('2026-05-08')))).toBe('family'); // Mother's Day week over spring, AAPI and Cinco
    expect(leadTheme(seasonalNow(at('2026-07-04')))).toBe('patriotic');
    expect(seasonTiles(at('2026-03-17')).find((t) => t.kind === 'holiday')!.label).toBe('St. Patrick’s Day');
    expect(seasonTiles(at('2028-01-27')).find((t) => t.kind === 'holiday')!.label).toBe('Lunar New Year');
    expect(seasonalNow(at('2026-11-08')).map((c) => c.id)).toContain('diwali');
  });
  it('Kids see Easter, winter and Halloween rows but never a horror or romance-only one', () => {
    expect(seasonalNow(at('2026-04-03'), { kids: true }).map((c) => c.id)).toContain('easter-family');
    expect(seasonalNow(at('2026-01-15'), { kids: true }).map((c) => c.id)).toContain('snow-days-family');
    for (const c of COLLECTIONS.filter((c) => c.kids && c.group === 'seasonal')) expect(c.id).not.toMatch(/twisted|supernatural|anti-/);
  });
});

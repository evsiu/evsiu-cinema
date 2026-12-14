// Season card timing (13 Dec 2026, Edison: "it's also wrong about when those are"): the live server showed New Year "in 13 days" and
// MLK Day "in 31 days" on 13 Dec 2026 (the counts went to the day each COLLECTION opens: 26 Dec, 13 Jan), Christmas had no count at all,
// and Hanukkah stayed on the shelf the day after its last night. A card now counts down to its occasion's own day, shows the count
// whether its collections are open yet or not, and leaves once the occasion is over.
import { describe, expect, it } from 'vitest';
import { SHELF_HOLIDAYS_MAX, seasonTiles } from '../../shared/catalog/brands';
import { COLLECTIONS, occasionTiming } from '../../shared/catalog/collections';
import { parseDateOverride } from '../../shared/catalog/collections';
import { rowsForDay } from '../../shared/rows';
import { THEMES, themesInSeason } from '../../shared/search/themes';

const at = (d: string) => parseDateOverride(d, new Date());
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
/** the YYYY-MM-DD `n` days after `d` */
const plus = (d: string, n: number) => iso(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000);
const card = (d: string, label: string) => seasonTiles(at(d)).find((t) => t.label === label);

// real dates, from published calendars (US holidays; Hanukkah / Passover begin at sundown on the date shown)
const KNOWN: Record<string, string[]> = {
  Christmas: ['2026-12-25', '2027-12-25', '2028-12-25'],
  'New Year': ['2027-01-01', '2028-01-01', '2029-01-01'],
  Halloween: ['2026-10-31', '2027-10-31', '2028-10-31'],
  'Valentine’s': ['2027-02-14', '2028-02-14'],
  'Martin Luther King Jr. Day': ['2027-01-18', '2028-01-17', '2029-01-15'],
  Thanksgiving: ['2026-11-26', '2027-11-25', '2028-11-23'],
  'Black Friday': ['2026-11-27', '2027-11-26', '2028-11-24'],
  Easter: ['2027-03-28', '2028-04-16'],
  Passover: ['2027-04-21', '2028-04-10'],
  Hanukkah: ['2026-12-04', '2027-12-24', '2028-12-12'],
  Diwali: ['2026-11-08', '2027-10-29', '2028-10-17'],
  Holi: ['2027-03-23', '2028-03-11'],
  'Game Day': ['2027-02-14', '2028-02-13'],
  'Lunar New Year': ['2027-02-06', '2028-01-26'],
  'St. Patrick’s Day': ['2027-03-17', '2028-03-17'],
  'Fourth of July': ['2027-07-04', '2028-07-04'],
  'Veterans Day': ['2026-11-11', '2027-11-11', '2028-11-11'],
  'Mother’s Day': ['2027-05-09', '2028-05-14'],
  'Father’s Day': ['2027-06-20', '2028-06-18'],
  'Memorial Day': ['2027-05-31', '2028-05-29'],
  'Labor Day Weekend': ['2027-09-06', '2028-09-04'],
  'Día de Muertos': ['2026-11-01', '2027-11-01', '2028-11-01'],
  Juneteenth: ['2027-06-19', '2028-06-19'],
  'Cinco de Mayo': ['2027-05-05', '2028-05-05'],
  'May the 4th': ['2027-05-04', '2028-05-04'],
};

describe('season cards count to the day itself', () => {
  it('13 Dec 2026 (the live report): Christmas in 12 days, New Year in 19, MLK Day in 36, Hanukkah gone', () => {
    const t = seasonTiles(at('2026-12-13'));
    // Edison 14 Dec: no card before its collections open, and they open 14 days before the day (New Year 18 Dec, MLK Day 4 Jan)
    expect(t.map((x) => [x.label, x.inDays])).toEqual([['Winter', undefined], ['Christmas', 12]]);
    expect(card('2026-12-17', 'New Year')).toBeUndefined();
    expect(card('2026-12-18', 'New Year')?.inDays).toBe(14);
    expect(card('2027-01-03', 'Martin Luther King Jr. Day')).toBeUndefined();
    expect(card('2027-01-04', 'Martin Luther King Jr. Day')?.inDays).toBe(14);
  });
  it('every count, every day from Dec 2026 to Dec 2028, lands on the real date', () => {
    let checked = 0;
    for (let n = 0; n < 760; n++) {
      const d = plus('2026-12-01', n);
      for (const t of seasonTiles(at(d))) {
        const known = KNOWN[t.label];
        if (!known || t.inDays === undefined) continue;
        const target = plus(d, t.inDays);
        if (target > '2028-12-31') continue;
        expect(known, `${d}: ${t.label} in ${t.inDays} days = ${target}`).toContain(target);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });
  it('a card counts down one a day, then shows no count on the day, then leaves once the day has passed', () => {
    for (const [label, days] of Object.entries(KNOWN)) {
      for (const day of days) {
        if (day > '2028-12-25') continue;
        const on = card(day, label);
        // on the day: the card is there, with no count
        if (on) expect(on.inDays, `${label} ${day}`).toBeUndefined();
        for (const k of [1, 2, 5]) {
          const before = card(plus(day, -k), label);
          if (before) expect(before.inDays, `${label} ${k} before ${day}`).toBe(k);
        }
      }
    }
  });
  it('a one-day occasion is off the shelf the day after (its collections may run on)', () => {
    for (const [label, d] of [['Christmas', '2026-12-26'], ['New Year', '2027-01-02'], ['Halloween', '2027-11-01'], ['Valentine’s', '2027-02-15'], ['Thanksgiving', '2026-11-27'], ['Martin Luther King Jr. Day', '2027-01-19']] as const) {
      expect(card(d, label), `${label} ${d}`).toBeUndefined();
    }
  });
  it('Hanukkah stays through its last day and leaves after it', () => {
    expect(card('2026-12-12', 'Hanukkah')).toBeDefined();
    expect(card('2026-12-13', 'Hanukkah')).toBeUndefined();
    expect(card('2028-01-01', 'Hanukkah')).toBeDefined(); // 2027's runs over New Year
    expect(card('2028-01-02', 'Hanukkah')).toBeUndefined();
  });
  it('a month-long observance carries no count while it is on, and counts to its first day before', () => {
    expect(card('2027-02-10', 'Black History Month')?.inDays).toBeUndefined();
    for (let n = 0; n < 366; n++) {
      const d = plus('2027-01-01', n);
      for (const t of seasonTiles(at(d))) if (t.inDays !== undefined) expect(t.inDays, `${d} ${t.label}`).toBeGreaterThan(0);
    }
  });
});

describe("Home's season rows follow the viewer's own day", () => {
  // the server builds the season rows for the Phoenix day and the days either side; each viewer keeps the ones for their own date
  const rows = [
    { id: 'trending' },
    { id: 'season-hanukkah', seasonDays: ['2026-12-11', '2026-12-12'] },
    { id: 'season-christmas', seasonDays: ['2026-12-11', '2026-12-12', '2026-12-13'] },
  ];
  it('a viewer already on the 13th (Auckland) no longer sees Hanukkah; one still on the 12th (Hawaii) does', () => {
    expect(rowsForDay(rows, '2026-12-13').map((r) => r.id)).toEqual(['trending', 'season-christmas']);
    expect(rowsForDay(rows, '2026-12-12').map((r) => r.id)).toEqual(['trending', 'season-hanukkah', 'season-christmas']);
  });
  it('rows with no season days are always kept', () => {
    expect(rowsForDay(rows, '2027-07-04').map((r) => r.id)).toEqual(['trending']);
    expect(rowsForDay(rows, undefined)).toHaveLength(3);
  });
});

describe('one rule for when a card is on the shelf, every day of two years', () => {
  it('a card is up exactly while its collections are open and its day has not passed; soonest first; caps hold', () => {
    for (let n = 0; n < 731; n++) {
      const d = plus('2027-01-01', n);
      const day = at(d);
      const t = seasonTiles(day);
      expect(t[0]!.kind, d).toBe('season');
      const h = t.slice(1);
      expect(h.length, d).toBeLessThanOrEqual(SHELF_HOLIDAYS_MAX);
      for (const x of h) {
        expect(x.live, `${d} ${x.label}`).toBe(true);
        // every collection behind a card is open that day: opening the card always shows titles
        for (const id of x.collections) expect(occasionTiming(COLLECTIONS.find((c) => c.id === id)!, day)?.live, `${d} ${x.label} ${id}`).toBe(true);
      }
      const inSeason = new Set(COLLECTIONS.filter((c) => c.group === 'seasonal' && !c.season && c.theme && c.window).filter((c) => { const o = occasionTiming(c, day); return o?.live && !o.passed; }).map((c) => c.id));
      const shownCols = new Set(h.flatMap((x) => x.collections));
      if (h.length < SHELF_HOLIDAYS_MAX) for (const id of inSeason) expect(shownCols.has(id), `${d}: ${id} in season but no card`).toBe(true);
      const dated = h.filter((x) => x.inDays !== undefined).map((x) => x.inDays!);
      expect(dated, d).toEqual([...dated].sort((a, b) => a - b));
      expect(new Set(h.map((x) => x.key)).size, d).toBe(h.length);
    }
  });
});

describe('a holiday\'s rows leave with its card', () => {
  // Edison 13 Dec: one rule. Live after PR 293 showed a Hanukkah row the day after Hanukkah (its window ran a day past the holiday)
  it('no holiday collection is still open after its occasion has passed, any day of 2027-2028', () => {
    for (let n = 0; n < 731; n++) {
      const d = plus('2027-01-01', n);
      for (const c of COLLECTIONS) {
        if (c.group !== 'seasonal' || c.season || !c.window) continue;
        expect(occasionTiming(c, at(d))?.passed, `${d} ${c.id}`).not.toBe(true);
      }
    }
  });
  it('the holiday title rows (search themes) end on the holiday too', () => {
    for (const t of THEMES) {
      if (t.group !== 'holidays' || !t.season || t.id === 'holiday') continue;
      if ('event' in t.season) expect(t.season.after, t.id).toBe(0);
    }
    expect(themesInSeason(at('2026-12-13')).map((t) => t.id)).not.toContain('hanukkah');
    expect(themesInSeason(at('2026-12-12')).map((t) => t.id)).toContain('hanukkah');
    expect(themesInSeason(at('2026-12-26')).map((t) => t.id)).not.toContain('christmas');
    expect(themesInSeason(at('2027-01-02')).map((t) => t.id)).not.toContain('new-year');
  });
});

// Edison 14 Dec (decision card "Month for big two, else 14 days"): Halloween from 1 Oct, Christmas from 25 Nov, every other dated
// holiday 14 days before its day, observances that last weeks (heritage months, Ramadan, the Olympics) from their first day.
const BIG_TWO_LEAD: Record<string, number> = { Halloween: 30, Christmas: 30 };
const HOLIDAY_LEAD_DAYS = 14;
const LONG_SPAN = 16;
describe('every holiday shows up the same number of days ahead', () => {
  it('each card first appears 30 days ahead (Halloween, Christmas), 14 (dated holidays) or on day one (long observances), 2027-2030', () => {
    const seen = new Map<string, string>();
    let checked = 0;
    let prev = new Set<string>();
    for (let n = 0; n < 4 * 366; n++) {
      const d = plus('2026-12-31', n);
      const t = seasonTiles(at(d)).slice(1);
      for (const x of t) {
        if (prev.has(x.label)) continue;
        // the first day of this card's run
        const span = Math.max(...x.collections.map((id) => occasionTiming(COLLECTIONS.find((c) => c.id === id)!, at(d))!.span));
        const want = BIG_TWO_LEAD[x.label] ?? (span >= LONG_SPAN ? 0 : HOLIDAY_LEAD_DAYS);
        if (n > 0) {
          expect(x.inDays ?? 0, `${d}: ${x.label} first shows ${x.inDays ?? 0} days ahead (span ${span})`).toBe(want);
          seen.set(x.label, d);
          checked++;
        }
      }
      prev = new Set(t.map((x) => x.label));
    }
    for (const label of Object.keys(KNOWN)) expect(seen.has(label), label).toBe(true);
    expect(checked).toBeGreaterThan(150);
  });
  it('the holiday title rows (search themes) open the same day as their card', () => {
    const themeLabel: Record<string, string> = { christmas: 'Christmas', halloween: 'Halloween', thanksgiving: 'Thanksgiving', valentines: 'Valentine’s', easter: 'Easter', 'new-year': 'New Year', hanukkah: 'Hanukkah', diwali: 'Diwali', 'lunar-new-year': 'Lunar New Year', 'fourth-of-july': 'Fourth of July', 'mothers-day': 'Mother’s Day', 'fathers-day': 'Father’s Day', 'st-patricks': 'St. Patrick’s Day', 'black-friday': 'Black Friday' };
    for (const th of THEMES) {
      if (th.group !== 'holidays' || !th.season || th.id === 'holiday') continue;
      const label = themeLabel[th.id];
      expect(label, `theme ${th.id} has a card`).toBeDefined();
      for (const day of KNOWN[label!]!) {
        if (day < '2027-02-01' || day > '2028-12-25') continue;
        const lead = BIG_TWO_LEAD[label!] ?? HOLIDAY_LEAD_DAYS;
        // Hanukkah / Diwali count to a day other than their span's first; the card's lead is what matters
        const first = plus(day, -lead);
        expect(card(first, label!), `${label} card on ${first}`).toBeDefined();
        expect(card(plus(first, -1), label!), `${label} card on ${plus(first, -1)}`).toBeUndefined();
        expect(themesInSeason(at(first)).map((x) => x.id), `${th.id} rows on ${first}`).toContain(th.id);
        expect(themesInSeason(at(plus(first, -1))).map((x) => x.id), `${th.id} rows on ${plus(first, -1)}`).not.toContain(th.id);
      }
    }
  });
});

// Season card timing (13 Dec 2026, Edison: "it's also wrong about when those are"): the live server showed New Year "in 13 days" and
// MLK Day "in 31 days" on 13 Dec 2026 (the counts went to the day each COLLECTION opens: 26 Dec, 13 Jan), Christmas had no count at all,
// and Hanukkah stayed on the shelf the day after its last night. A card now counts down to its occasion's own day, shows the count
// whether its collections are open yet or not, and leaves once the occasion is over.
import { describe, expect, it } from 'vitest';
import { SHELF_AHEAD_DAYS, SHELF_HOLIDAYS, SHELF_HOLIDAYS_MAX, seasonTiles } from '../../shared/catalog/brands';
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
    expect(t.map((x) => [x.label, x.inDays])).toEqual([['Winter', undefined], ['Christmas', 12], ['New Year', 19], ['Martin Luther King Jr. Day', 36], ['Awards Season', 38]]);
    expect(t.find((x) => x.label === 'Christmas')!.live).toBe(true);
    expect(t.find((x) => x.label === 'New Year')!.opensIn).toBe(13);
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
    expect(checked).toBeGreaterThan(1000);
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
  it('in season = shown; coming up only within the look-ahead; never after its day; soonest first; caps hold', () => {
    for (let n = 0; n < 731; n++) {
      const d = plus('2027-01-01', n);
      const day = at(d);
      const t = seasonTiles(day);
      expect(t[0]!.kind, d).toBe('season');
      const h = t.slice(1);
      expect(h.length, d).toBeGreaterThan(0);
      expect(h.length, d).toBeLessThanOrEqual(SHELF_HOLIDAYS_MAX);
      const live = h.filter((x) => x.live);
      const soon = h.filter((x) => !x.live);
      // every occasion in season (collections open, day not passed) has its card, up to the cap
      const inSeason = new Set(COLLECTIONS.filter((c) => c.group === 'seasonal' && !c.season && c.theme && c.window).filter((c) => { const o = occasionTiming(c, day); return o?.live && !o.passed; }).map((c) => c.id));
      const shownCols = new Set(live.flatMap((x) => x.collections));
      if (live.length < SHELF_HOLIDAYS_MAX) for (const id of inSeason) expect(shownCols.has(id), `${d}: ${id} in season but no card`).toBe(true);
      // coming-up cards: within the look-ahead (or the lone fallback), counted down, soonest first, only to fill the shelf
      for (const x of soon) if (h.length > 1) expect(x.inDays!, `${d} ${x.label}`).toBeLessThanOrEqual(SHELF_AHEAD_DAYS);
      expect(soon.map((x) => x.inDays), d).toEqual([...soon.map((x) => x.inDays)].sort((a, b) => a! - b!));
      if (soon.length) expect(h.length, d).toBeLessThanOrEqual(SHELF_HOLIDAYS);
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

import { describe, expect, it } from 'vitest';
import { THEMES, themesInSeason } from '../../shared/search/themes';
import { COLLECTIONS, inWindow as colInWindow } from '../../shared/catalog/collections';

const noon = (iso: string) => new Date(`${iso}T19:00:00Z`); // noon in America/Phoenix
const live = (iso: string) => themesInSeason(noon(iso)).map((t) => t.id);

// theme id -> the collection whose window it must equal (one calendar, two surfaces)
const SAME: Record<string, string> = {
  christmas: 'christmas', halloween: 'halloween', thanksgiving: 'thanksgiving', valentines: 'valentines', easter: 'easter', 'new-year': 'new-year',
  hanukkah: 'hanukkah', diwali: 'diwali', 'lunar-new-year': 'lunar-new-year', 'fourth-of-july': 'fourth-of-july', 'mothers-day': 'mothers-day',
  'fathers-day': 'fathers-day', 'st-patricks': 'st-patricks', 'summer-vacation': 'summer', winter: 'snow-days', spring: 'spring-road-trips', autumn: 'cozy-autumn',
};

describe('search theme windows follow the real calendar', () => {
  it('uses the same window as the matching collection, for every themed holiday', () => {
    for (const [tid, cid] of Object.entries(SAME)) {
      const t = THEMES.find((x) => x.id === tid)!;
      const c = COLLECTIONS.find((x) => x.id === cid)!;
      expect(t.season, tid).toEqual(c.window);
    }
  });
  it('agrees with the collections on every day of 2026–2029', () => {
    for (let n = 0; n < 4 * 366; n++) {
      const at = new Date(Date.UTC(2026, 0, 1, 19) + n * 86_400_000);
      for (const [tid, cid] of Object.entries(SAME)) {
        const t = THEMES.find((x) => x.id === tid)!;
        const c = COLLECTIONS.find((x) => x.id === cid)!;
        expect(themesInSeason(at).some((x) => x.id === t.id), `${tid} ${at.toISOString()}`).toBe(colInWindow(c.window!, at) && (t.group === 'holidays' || t.group === 'styles'));
      }
    }
  });
  it('Diwali 2026 (Lakshmi Puja 8 Nov) is live through the last of its five days (10 Nov) and not after', () => {
    for (const d of ['2026-11-01', '2026-11-06', '2026-11-08', '2026-11-10']) expect(live(d), d).toContain('diwali');
    expect(live('2026-11-11')).not.toContain('diwali');
    expect(live('2026-10-29')).not.toContain('diwali');
    expect(live('2026-10-30')).toContain('diwali'); // opens 7 days before the 6 Nov start of the five days
  });
  it('moving holidays land on their real dates in later years', () => {
    expect(live('2027-10-29')).toContain('diwali'); // 29 Oct 2027
    expect(live('2028-10-17')).toContain('diwali');
    expect(live('2027-12-25')).toContain('hanukkah'); // 25 Dec 2027
    expect(live('2028-12-20')).toContain('hanukkah'); // 13–21 Dec 2028
    expect(live('2028-12-28')).not.toContain('hanukkah');
    expect(live('2027-03-28')).toContain('easter');
    expect(live('2028-04-16')).toContain('easter');
    expect(live('2027-02-06')).toContain('lunar-new-year');
    expect(live('2028-01-26')).toContain('lunar-new-year');
    expect(live('2028-11-23')).toContain('thanksgiving');
    expect(live('2028-11-25')).not.toContain('thanksgiving');
  });
  it('winter includes 29 February in a leap year', () => {
    expect(live('2028-02-29')).toContain('winter');
    expect(live('2028-03-01')).not.toContain('winter');
    expect(live('2027-02-28')).toContain('winter');
  });
  it('judges the day in America/Phoenix, not the server zone', () => {
    // 07:00Z on 1 Oct is midnight in Phoenix; 06:59Z is still 30 Sep
    expect(themesInSeason(new Date('2026-10-01T06:59:00Z')).map((t) => t.id)).not.toContain('halloween');
    expect(themesInSeason(new Date('2026-10-01T07:00:00Z')).map((t) => t.id)).toContain('halloween');
  });
});

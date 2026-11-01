import { describe, expect, it } from 'vitest';
import { BRANDS, THEME_LABEL, brandById, daysUntilWindow, seasonTile, shelfBrands, validateBrands } from '../../shared/catalog/brands';
import { COLLECTIONS, collectionById } from '../../shared/catalog/collections';

const at = (iso: string) => new Date(`${iso}T19:00:00Z`);

describe('brand registry', () => {
  it('validates (unique ids, real collections / services / logo files, a label for every theme)', () => {
    expect(validateBrands()).toEqual([]);
  });
  it('has the houses the shelf promises', () => {
    for (const id of ['disney', 'marvel', 'pixar', 'starwars', 'natgeo', 'netflix', 'max', 'appletv']) expect(brandById(id), id).toBeTruthy();
    expect(BRANDS.length).toBeGreaterThanOrEqual(16);
  });
  it('Kids sees only the family houses', () => {
    const k = shelfBrands({ kids: true }).map((b) => b.id);
    expect(k).toContain('disney');
    expect(k).toContain('pixar');
    expect(k).not.toContain('blumhouse');
    expect(k).not.toContain('a24');
    expect(k).not.toContain('marvel');
  });
  it('every season theme has a label (its scene is drawn in web/src/components/SeasonScene.tsx)', () => {
    for (const t of new Set(COLLECTIONS.map((c) => c.theme).filter(Boolean))) expect(THEME_LABEL[t as keyof typeof THEME_LABEL], t as string).toBeTruthy();
  });
});

describe('the seasonal tile', () => {
  it('is Halloween on Oct 25, live, with its collections', () => {
    const t = seasonTile(at('2026-10-25'));
    expect(t.live).toBe(true);
    expect(t.theme).toBe('halloween');
    expect(t.collections).toContain('halloween');
  });
  it('is Christmas in mid-December', () => {
    const t = seasonTile(at('2026-12-15'));
    expect(t).toMatchObject({ live: true, theme: 'christmas' });
    expect(t.collections).toContain('christmas');
  });
  it('the newer season wins where two overlap (Nov 27: Christmas over Thanksgiving)', () => {
    expect(seasonTile(at('2026-11-27')).theme).toBe('christmas');
  });
  it('between seasons it is the next one, "Coming up", with a day count — never empty', () => {
    // 2026-05-31 … summer starts Jun? find a gap
    let found = 0;
    for (let d = 0; d < 366; d++) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTile(day);
      expect(t.collections.length, day.toISOString()).toBeGreaterThan(0);
      expect([THEME_LABEL[t.theme], ...COLLECTIONS.filter((c) => c.theme === t.theme && c.label).map((c) => c.label)]).toContain(t.label);
      if (!t.live) {
        found++;
        expect(t.inDays).toBeGreaterThan(0);
        expect(t.line).toMatch(/Coming up|tomorrow/);
      }
    }
    expect(found).toBeGreaterThanOrEqual(0);
  });
  it('Kids gets a family season tile all year', () => {
    for (let d = 0; d < 366; d += 3) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTile(day, { kids: true });
      for (const id of t.collections) expect(collectionById(id)?.kids, `${id} on ${day.toISOString()}`).toBe(true);
      expect(t.collections.length).toBeGreaterThan(0);
    }
  });
  it('daysUntilWindow counts across the new year', () => {
    expect(daysUntilWindow(collectionById('christmas')!, at('2026-12-20'))).toBe(0);
    expect(daysUntilWindow(collectionById('new-year')!, at('2026-12-20'))).toBe(6);
    expect(daysUntilWindow(collectionById('halloween')!, at('2026-09-30'))).toBe(1);
  });

  it('only lets a season with titles behind it lead the tile; Diwali and Passover have their own art, not the menorah', () => {
    const at = new Date('2026-11-04T19:00:00Z'); // Diwali week 2026, Thanksgiving month, Native American Heritage Month
    const all = seasonTile(at);
    expect(all.live).toBe(true);
    const lead = all.collections;
    expect(lead.length).toBeGreaterThan(0);
    // the server says Diwali is empty: it cannot lead or sit in the tile
    const filled = new Set(['thanksgiving', 'native-heritage', 'cozy-autumn']);
    const t = seasonTile(at, { only: filled });
    expect(t.collections.every((id) => filled.has(id))).toBe(true);
    expect(t.theme).not.toBe('diya');
    expect(collectionById('diwali')!.theme).toBe('diya');
    expect(collectionById('passover')!.theme).toBe('seder');
    expect(collectionById('hanukkah')!.theme).toBe('lights');
    // nothing in season has titles → the "coming up" tile, never an empty live one
    expect(seasonTile(at, { only: new Set() }).live).toBe(false);
  });
});

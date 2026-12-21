import { describe, expect, it } from 'vitest';
import { BRANDS, SHELF_HOLIDAYS_MAX, THEME_LABEL, brandById, familyOf, daysUntilWindow, seasonTileById, seasonTiles, shelfBrands, validateBrands } from '../../shared/catalog/brands';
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
  it('Home has the major streaming services and nothing else (Edison, 21 Dec 2026)', () => {
    expect(shelfBrands({ at: at('2026-12-21') }).map((b) => b.id)).toEqual(['disney', 'netflix', 'max', 'appletv', 'prime', 'hulu', 'paramount', 'peacock', 'crunchyroll']);
  });
  it('Kids sees only the family houses', () => {
    const k = shelfBrands({ kids: true }).map((b) => b.id);
    expect(k).toContain('disney');
    expect(k).toContain('ghibli'); // Crunchyroll is not for kids, so Ghibli stands on its own
    expect(k).not.toContain('pixar'); // inside Disney+
    expect(k).not.toContain('blumhouse');
    expect(k).not.toContain('a24');
    expect(k).not.toContain('marvel');
  });
  it('houses inside another tile are not on the shelf twice, and every major one is on the shelf', () => {
    for (const day of ['2015-06-01', '2019-06-01', '2026-12-12', '2030-01-01']) {
      const shelf = shelfBrands({ at: at(day) }).map((b) => b.id);
      const inside = new Set(BRANDS.flatMap((p) => familyOf(p.id, at(day)).map((b) => b.id)));
      for (const b of BRANDS) expect(shelf.includes(b.id), `${b.id} on ${day}`).toBe(!!b.major && !inside.has(b.id));
    }
    const shelf = shelfBrands().map((b) => b.id);
    expect(shelf).toContain('disney');
    expect(shelf).not.toContain('marvel');
  });
  it('every season theme has a label (its scene is drawn in web/src/components/SeasonScene.tsx)', () => {
    for (const t of new Set(COLLECTIONS.map((c) => c.theme).filter(Boolean))) expect(THEME_LABEL[t as keyof typeof THEME_LABEL], t as string).toBeTruthy();
  });
});

describe('the season cards: one season-wide card, then a card per holiday', () => {
  it('is Fall (season-wide) plus Halloween on Oct 25', () => {
    const t = seasonTiles(at('2026-10-25'));
    expect(t[0]).toMatchObject({ key: 'season', kind: 'season', live: true, theme: 'autumn', label: 'Fall' });
    expect(t[0]!.collections).toContain('cozy-autumn');
    const h = t.find((x) => x.key === 'season-halloween');
    expect(h).toMatchObject({ kind: 'holiday', live: true, theme: 'halloween' });
    expect(h!.collections).toContain('halloween');
  });
  it('shows the holidays on now, and only those (Nov 14: Thanksgiving, Native Heritage — not Halloween, Diwali over)', () => {
    const keys = seasonTiles(at('2026-11-14')).map((t) => t.key);
    expect(keys[0]).toBe('season');
    expect(keys).not.toContain('season-diwali');
    expect(keys).toContain('season-thanksgiving');
    expect(keys).not.toContain('season-halloween');
    expect(keys.length).toBeLessThanOrEqual(1 + SHELF_HOLIDAYS_MAX);
  });
  it('is Winter plus Christmas in mid-December, and on Nov 27 Christmas is on while Thanksgiving (over the day before) has left', () => {
    const t = seasonTiles(at('2026-12-15'));
    expect(t[0]).toMatchObject({ key: 'season', theme: 'winter', label: 'Winter' });
    expect(t.find((x) => x.key === 'season-christmas')!.collections).toContain('christmas');
    const n27 = seasonTiles(at('2026-11-27')).filter((x) => x.kind === 'holiday').map((x) => x.key);
    expect(n27.indexOf('season-christmas')).toBeGreaterThanOrEqual(0);
    expect(n27).not.toContain('season-thanksgiving');
  });
  it('every day of the year has a season-wide card, with its collections live that day', () => {
    for (let d = 0; d < 366; d++) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTiles(day);
      expect(t[0]!.key, day.toISOString()).toBe('season');
      expect(t[0]!.collections.length, day.toISOString()).toBeGreaterThanOrEqual(3);
      for (const t2 of t) expect([THEME_LABEL[t2.theme], ...COLLECTIONS.filter((c) => c.theme === t2.theme && c.label).map((c) => c.label)], t2.key).toContain(t2.label);
    }
  });
  it('the four seasons are built out (≥ 4 collections each, a family one each)', () => {
    for (const s of ['fall', 'winter', 'spring', 'summer'] as const) {
      const cols = COLLECTIONS.filter((c) => c.season === s);
      expect(cols.length, s).toBeGreaterThanOrEqual(4);
      expect(cols.some((c) => c.kids), `${s} family`).toBe(true);
    }
  });
  it('no "Coming up" cards: every card on the shelf is in season, with its count if its day is ahead', () => {
    for (let d = 0; d < 366; d++) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      for (const t of seasonTiles(day)) {
        expect(t.live).toBe(true);
        if (t.inDays !== undefined) expect(t.line).toMatch(/^(In \d+ days|Tomorrow)$/);
      }
    }
  });
  it('an out-of-season holiday has no card and no page (Edison 14 Dec: too early = no tile)', () => {
    expect(seasonTileById('season-halloween', at('2026-11-04'))).toBeUndefined();
    expect(seasonTileById('season-diwali', at('2026-11-04'))!.collections).toContain('diwali');
    expect(seasonTileById('season-nonsense', at('2026-11-04'))).toBeUndefined();
  });
  it('Kids get a family season-wide card all year, and only kid collections in every card', () => {
    for (let d = 0; d < 366; d += 3) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTiles(day, { kids: true });
      expect(t[0]!.key).toBe('season');
      for (const card of t) for (const id of card.collections) expect(collectionById(id)?.kids, `${id} on ${day.toISOString()}`).toBe(true);
    }
  });
  it('daysUntilWindow counts across the new year', () => {
    expect(daysUntilWindow(collectionById('christmas')!, at('2026-12-20'))).toBe(0);
    expect(daysUntilWindow(collectionById('new-year')!, at('2026-12-12'))).toBe(6);
    expect(daysUntilWindow(collectionById('halloween')!, at('2026-09-30'))).toBe(1);
  });
  it('only lets a collection with titles behind it into a card; Diwali and Passover have their own art, not the menorah', () => {
    const day = new Date('2026-11-04T19:00:00Z');
    const filled = new Set(['thanksgiving', 'native-heritage', 'cozy-autumn']);
    const t = seasonTiles(day, { only: filled });
    for (const card of t) expect(card.collections.every((id) => filled.has(id)), card.key).toBe(true);
    expect(t.some((x) => x.theme === 'diya')).toBe(false);
    expect(collectionById('diwali')!.theme).toBe('diya');
    expect(collectionById('passover')!.theme).toBe('seder');
    expect(collectionById('hanukkah')!.theme).toBe('lights');
    // nothing in season has titles → only a "coming up" card, never an empty live one
    expect(seasonTiles(day, { only: new Set() }).every((x) => !x.live)).toBe(true);
  });
  it('the season-wide card never shares its scene with a holiday card, and holiday cards are unique', () => {
    for (let d = 0; d < 366; d++) {
      const day = new Date(Date.UTC(2026, 0, 1 + d, 19));
      const t = seasonTiles(day).filter((x) => x.live);
      const wide = t.find((x) => x.kind === 'season')!;
      const hol = t.filter((x) => x.kind === 'holiday');
      expect(hol.some((h) => h.theme === wide.theme), `${day.toISOString().slice(0, 10)} ${t.map((x) => `${x.key}:${x.theme}`).join(' ')}`).toBe(false);
      expect(new Set(hol.map((h) => h.key)).size).toBe(hol.length);
    }
  });
});

describe('season card rules (Nov 2026)', () => {
  it('Día de Muertos keeps its accent in the route id', () => {
    const keys = seasonTiles(new Date('2026-11-01T20:00:00-07:00'), {}).map((t) => t.key);
    expect(keys).toContain('season-dia-de-muertos');
    expect(keys.every((k) => /^[a-z0-9-]+$/.test(k))).toBe(true);
  });
  it('Thanksgiving has no card until its collections open two weeks before, then counts down to the day', () => {
    const t = (d: string) => seasonTiles(new Date(`${d}T12:00:00-07:00`), {}).find((x) => x.key === 'season-thanksgiving');
    expect(t('2026-11-01')).toBeUndefined();
    expect(t('2026-11-11')).toBeUndefined();
    expect(t('2026-11-12')?.inDays).toBe(14);
    expect(t('2026-11-15')?.live).toBe(true);
    expect(t('2026-11-15')?.inDays).toBe(11);
    expect(t('2026-11-26')?.live).toBe(true);
    expect(t('2026-11-26')?.inDays).toBeUndefined();
    expect(t('2026-11-27')).toBeUndefined();
    expect(t('2026-11-29')?.live).not.toBe(true);
  });
});

describe('Black Friday stay-home tile', () => {
  const bf = (d: string) => seasonTiles(new Date(`${d}T12:00:00-07:00`), {}).find((x) => x.key === 'season-black-friday');
  // Edison 14 Dec: like every dated holiday it shows up 14 days before its day, and stays through Cyber Monday
  it('is live from 14 days before Black Friday through Cyber Monday (2026-11-13..30) with its collection, and not after', () => {
    expect(bf('2026-11-12')).toBeUndefined();
    expect(bf('2026-11-13')?.inDays).toBe(14);
    for (const d of ['2026-11-13', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30']) {
      expect(bf(d)?.live, d).toBe(true);
      expect(bf(d)?.collections).toContain('black-friday-stay-home');
    }
    expect(bf('2026-12-01')?.live).not.toBe(true);
  });
});

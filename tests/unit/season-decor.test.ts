// Seasonal decorations audit (13 Dec): each holiday's card carries its own name and a scene that fits it. Before, Hispanic Heritage
// Month's card read "Black History Month" (both share the heritage look and only one had a label), Día de Muertos showed Halloween's
// pumpkins, St. Patrick's a globe, May the 4th a sports field and Golden Week Chinese lanterns.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { seasonShelfCollections, seasonTiles, validateBrands } from '../../shared/catalog/brands';
import { parseDateOverride } from '../../shared/catalog/collections';
import { SeasonScene } from '../../web/src/components/SeasonScene';

const tilesOn = (d: string) => seasonTiles(parseDateOverride(d, new Date()));

describe('season cards: names and scenes', () => {
  it('the registry gives every holiday a name of its own', () => expect(validateBrands()).toEqual([]));
  it.each([
    ['2027-09-20', 'Hispanic Heritage Month', 'heritage'],
    ['2028-02-10', 'Black History Month', 'heritage'],
    ['2027-10-30', 'Día de Muertos', 'muertos'],
    ['2027-03-15', 'St. Patrick’s Day', 'shamrock'],
    ['2027-05-03', 'May the 4th', 'galaxy'],
    ['2027-05-01', 'Golden Week', 'koinobori'],
  ])('%s: %s card, %s scene', (d, label, theme) => {
    const t = tilesOn(d).find((x) => x.label === label);
    expect(t, `${label} on ${d}: ${tilesOn(d).map((x) => x.label).join(', ')}`).toBeTruthy();
    expect(t!.theme).toBe(theme);
  });
  it('no card in a whole year is named after another holiday', () => {
    for (let i = 0; i < 366; i++) {
      const at = new Date(parseDateOverride('2027-01-01', new Date()).getTime() + i * 86_400_000);
      // in season only in February; before it, at most a "Coming up" card counting down to 1 February
      for (const t of seasonTiles(at)) if (t.label === 'Black History Month' && t.live) expect(at.getUTCMonth(), at.toISOString()).toBe(1);
    }
  });
  it('two drawings of one theme on a page get their own gradient (a shared id can paint blank)', () => {
    const html = renderToStaticMarkup(createElement('div', null, createElement(SeasonScene, { theme: 'heritage' }), createElement(SeasonScene, { theme: 'heritage' })));
    const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(html).toContain(`url(#${id})`);
  });
});

describe('every card survives the server\'s has-titles filter', () => {
  // live 13 Dec 2026: the server only checked in-season collections, the shelf keeps only cards whose collections it lists, so the New
  // Year card never showed next to Christmas. The server now checks seasonShelfCollections.
  const at = (d: string) => parseDateOverride(d, new Date());
  it.each(['2026-12-13', '2026-11-01', '2027-01-20', '2026-10-20', '2028-03-01'])('%s: every card is still drawn when the server lists what it checked', (d) => {
    const all = seasonTiles(at(d));
    const only = new Set(seasonShelfCollections(at(d)).map((c) => c.id));
    expect(seasonTiles(at(d), { only }).map((t) => t.key)).toEqual(all.map((t) => t.key));
  });
  it('26 Dec 2026: New Year is on the shelf the day its collections open, counted to 1 January', () => {
    const only = new Set(seasonShelfCollections(at('2026-12-26')).map((c) => c.id));
    expect(seasonTiles(at('2026-12-26'), { only }).find((t) => t.key === 'season-new-year')?.line).toBe('In 6 days');
  });

});

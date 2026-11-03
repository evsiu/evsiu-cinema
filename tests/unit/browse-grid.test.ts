// Browse-all on a Fire TV: the grid is windowed (a few dozen cards in the DOM however many titles are loaded), the 4K chip is gone,
// the Language filter lists real languages, and the preview level is audible. No DOM here: the windowing maths is pure and the markup
// is rendered to a string.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { TitleSummary } from '../../shared/types';
import { itemRange, nearEnd, OVERSCAN_DOWN, OVERSCAN_UP, rowCount, rowOf, scrollForIndex, visibleRows } from '../../web/src/components/gridWindow';

vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const store = new Map<string, string>();
  g.window = g;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.document = { documentElement: { classList: { contains: () => false, add: () => undefined, remove: () => undefined }, dataset: {}, style: {} }, addEventListener: () => undefined, createElement: () => ({ style: {}, setAttribute: () => undefined, getContext: () => null }), querySelector: () => null, body: {} };
  g.matchMedia = () => ({ matches: false, addEventListener: () => undefined, addListener: () => undefined });
  g.addEventListener = () => undefined;
  g.location = { href: 'http://localhost/', search: '', hash: '', pathname: '/' };
});
vi.mock('../../web/src/app/context', () => ({ useApp: () => ({ source: {}, settings: {}, profile: null }), useData: () => ({}) }));

const mk = (n: number): TitleSummary[] =>
  Array.from({ length: n }, (_, i) => ({ id: `tmdb-movie-${i}`, kind: 'movie', title: `Title ${i}`, year: 2020, genres: ['Drama'], overview: '', poster: { kind: 'url', url: `/p${i}.jpg` }, backdrop: { kind: 'url', url: `/b${i}.jpg` }, availability: { state: 'ondemand' } }) as unknown as TitleSummary);
const nodes = (html: string) => (html.match(/<[a-z][^>]*>/g) ?? []).length;

describe('windowing maths', () => {
  const ROW_H = 330;
  const COLS = 7;
  it('mounts a bounded number of rows at every scroll position of a 2000-title grid', () => {
    const rows = rowCount(2000, COLS);
    expect(rows).toBe(286);
    let max = 0;
    for (let y = 0; y <= rows * ROW_H; y += 97) {
      const [s, e] = visibleRows(y, 1080, 600, ROW_H, rows);
      const [a, b] = itemRange([s, e], COLS, 2000);
      max = Math.max(max, b - a);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(e).toBeLessThanOrEqual(rows);
      expect(e).toBeGreaterThan(s);
    }
    // 1080 px = 3.3 rows on screen + overscan 2 up + 3 down
    expect(max).toBeLessThanOrEqual((Math.ceil(1080 / ROW_H) + 1 + OVERSCAN_UP + OVERSCAN_DOWN) * COLS);
    expect(max).toBeLessThan(80);
  });
  it('the row on screen is always inside the window (D-pad focus never lands on an unmounted card)', () => {
    const rows = rowCount(2000, COLS);
    for (let idx = 0; idx < 2000; idx += 13) {
      const scrollTop = 600 + rowOf(idx, COLS) * ROW_H - 1080 * 0.3; // revealFocused puts the focused row near the upper third
      const [s, e] = visibleRows(Math.max(0, scrollTop), 1080, 600, ROW_H, rows);
      expect(rowOf(idx, COLS)).toBeGreaterThanOrEqual(s);
      expect(rowOf(idx, COLS)).toBeLessThan(e);
      // and at least OVERSCAN rows exist above and below it (up / down arrows have somewhere to go) except at the ends
      if (rowOf(idx, COLS) >= OVERSCAN_UP && rowOf(idx, COLS) < rows - 2) expect(rowOf(idx, COLS) + 1).toBeLessThan(e);
    }
  });
  it('prefetch: the next page is asked for when the window is within 6 rows of the end', () => {
    const rows = rowCount(60, COLS); // 9 rows
    expect(nearEnd(visibleRows(0, 1080, 600, ROW_H, rows), rows)).toBe(true);
    const big = rowCount(2000, COLS);
    expect(nearEnd(visibleRows(0, 1080, 600, ROW_H, big), big)).toBe(false);
    expect(nearEnd(visibleRows(big * ROW_H, 1080, 600, ROW_H, big), big)).toBe(true);
    expect(nearEnd([0, 0], 0)).toBe(false);
  });
  it('Back: the saved card scrolls to a third of the way down', () => {
    expect(scrollForIndex(700, COLS, ROW_H, 600, 1080)).toBe(600 + 100 * ROW_H - 324);
    expect(scrollForIndex(0, COLS, ROW_H, 0, 1080)).toBe(0);
  });
});

describe('VirtualGrid markup', () => {
  it('2000 titles: the DOM holds a few dozen cards, not 2000 (performance guard)', async () => {
    const { VirtualGrid } = await import('../../web/src/components/VirtualGrid');
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(VirtualGrid, { items: mk(2000), focusPrefix: 'BROWSE' })));
    const cards = (html.match(/poster-card/g) ?? []).length;
    expect(cards).toBeGreaterThan(0);
    expect(cards).toBeLessThanOrEqual(48);
    expect(html).toContain('data-total="2000"');
    expect(html).toContain('data-fk="BROWSE-0"');
    expect(html).not.toContain('data-fk="BROWSE-1999"');
    const perCard = nodes(html) / cards;
    // the guard: elements for 2000 titles stay under 1500 (rendering all of them would be ~2000 × the per-card count)
    expect(nodes(html)).toBeLessThan(1500);
    expect(perCard).toBeLessThan(40);
  });
  it('an empty result says so', async () => {
    const { VirtualGrid } = await import('../../web/src/components/VirtualGrid');
    expect(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(VirtualGrid, { items: [], empty: 'No titles match these filters.' })))).toContain('No titles match these filters.');
  });
});

describe('Browse filters', () => {
  it('has no 4K option; Language lists English (default), Any and real languages', async () => {
    const { FILTERS, parseFilters } = await import('../../web/src/pages/Browse');
    expect(FILTERS.some((f) => (f.key as string) === 'is4k')).toBe(false);
    expect(JSON.stringify(FILTERS)).not.toContain('4K');
    const lang = FILTERS.find((f) => f.key === 'language')!;
    expect(lang.opts[0]).toEqual({ v: '', label: 'English' });
    expect(lang.opts.map((o) => o.v)).toEqual(expect.arrayContaining(['any', 'ko', 'ja', 'es', 'fr', 'de', 'hi']));
    expect(parseFilters(new URLSearchParams('kind=show&language=ko&genre=drama&sort=score'))).toMatchObject({ kind: 'show', language: 'ko', genre: 'drama', sort: 'score' });
    expect(parseFilters(new URLSearchParams('is4k=1')).is4k).toBeUndefined();
  });
});

describe('preview volume', () => {
  it('the default setting is clearly audible on a TV: about 0.45-0.5 (was 0.28 at TV scale 0.6, 0.115 before that)', async () => {
    const { previewGain, previewLevel, TV_VOLUME_SCALE } = await import('../../web/src/components/previewGain');
    expect(TV_VOLUME_SCALE).toBeGreaterThanOrEqual(0.9);
    expect(TV_VOLUME_SCALE).toBeLessThanOrEqual(1);
    const def = previewLevel(60, true);
    expect(def).toBeGreaterThanOrEqual(0.43);
    expect(def).toBeLessThanOrEqual(0.5);
    expect(def).toBeGreaterThan(previewGain(60) * 0.6 * 1.4); // clearly louder than the old 0.28
    expect(previewLevel(60, false)).toBeCloseTo(previewGain(60));
  });
  it('0 stays silent, the user setting is honoured step by step and the level never exceeds 1', async () => {
    const { previewLevel } = await import('../../web/src/components/previewGain');
    expect(previewLevel(0, true)).toBe(0);
    expect(previewLevel(0, false)).toBe(0);
    for (let v = 1; v <= 100; v++) expect(previewLevel(v, true)).toBeGreaterThan(previewLevel(v - 1, true));
    for (let v = -20; v <= 300; v += 7) {
      expect(previewLevel(v, true)).toBeLessThanOrEqual(1);
      expect(previewLevel(v, true)).toBeGreaterThanOrEqual(0);
    }
    expect(previewLevel(100, true)).toBe(1);
  });
});

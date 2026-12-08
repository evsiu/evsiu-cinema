// Paging without silent caps, the library / available split, filter counts, the seasonal rail's place and the mock engine's completeness.
import { describe, expect, it } from 'vitest';
import { SearchIndex, compileQuery, compileTheme } from '../../shared/search/engine';
import { buildSearchPage, buildThemeList, docFromSummary } from '../../shared/search/page';
import { themeById } from '../../shared/search/themes';
import { describeQuery, parseQuery } from '../../shared/search/parse';
import { balanceRows } from '../../shared/rows';
import { synthChristmas } from '../../web/src/data/mock/searchMock';
import type { Row } from '../../shared/types';

const titles = synthChristmas(60); // 60 films + 20 series, a third of each in the library
const idx = new SearchIndex(titles.map((t) => docFromSummary(t)));
const run = (q: string, extra: Record<string, unknown> = {}, page = 1, pageSize = 30) => {
  const cq = compileQuery(q);
  const hits = idx.search(cq, { prefix: true });
  return buildSearchPage({ query: { q, page, pageSize, ...extra }, text: q, themes: [], libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library), upstreamMore: false });
};

describe('paging (nothing silently capped)', () => {
  it('"christmas": every title is counted and the pages add up to all of them, no duplicates', () => {
    const p1 = run('christmas');
    expect(p1.total).toBe(80);
    expect(p1.counts.movies + p1.counts.shows).toBe(80);
    expect(p1.items).toHaveLength(30);
    const ids = new Set(p1.items.map((t) => t.id));
    for (let n = 2; n <= 3; n++) for (const t of run('christmas', {}, n).items) { expect(ids.has(t.id)).toBe(false); ids.add(t.id); }
    expect(ids.size).toBe(80);
    expect(run('christmas', {}, 3).hasMore).toBe(false);
    expect(p1.hasMore).toBe(true);
  });
  it('the library comes first, then what can be got; the counts say how many of each', () => {
    const p = run('christmas', {}, 1, 120);
    const firstAvail = p.items.findIndex((t) => t.availability.state !== 'ready');
    expect(p.counts.library).toBe(p.items.filter((t) => t.availability.state === 'ready').length);
    expect(p.items.slice(firstAvail).every((t) => t.availability.state !== 'ready')).toBe(true);
    expect(p.counts.library + p.counts.available).toBe(80);
  });
  it('a title that only the overview mentions is found (a title-only search would miss every fourth one)', () => {
    const named = titles.filter((t) => /Christmas/.test(t.title)).length;
    expect(named).toBeLessThan(titles.length);
    expect(run('christmas', {}, 1, 120).total).toBe(80);
  });
  it('filters change the counts and the pages: where / kind / genre', () => {
    expect(run('christmas', { where: 'nas' }, 1, 120).items.every((t) => t.availability.state === 'ready')).toBe(true);
    expect(run('christmas', { kind: 'show' }, 1, 120).total).toBe(20);
    expect(run('christmas', { kind: 'movie' }, 1, 120).total).toBe(60);
    const fam = run('christmas', { genre: 'family' }, 1, 120);
    expect(fam.total).toBeGreaterThan(0);
    expect(fam.total).toBeLessThan(80);
    expect(fam.items.every((t) => t.genres.includes('Family'))).toBe(true);
  });
});

describe('theme landing', () => {
  it('lists every title the theme matches, sortable', () => {
    const th = themeById('christmas')!;
    const hits = idx.search(compileTheme(th), { prefix: false });
    const p = buildSearchPage({ query: { q: '', theme: 'christmas', pageSize: 120, sort: 'newest' }, text: '', theme: th, themes: [th], libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library), upstreamMore: false });
    expect(p.total).toBe(80);
    const years = p.items.filter((t) => t.availability.state === 'ready').map((t) => t.year);
    expect([...years].sort((a, b) => b - a)).toEqual(years);
  });
  it('the taxonomy has 60+ themes in groups, and December puts Christmas in season', () => {
    const l = buildThemeList(new Date('2026-12-05T12:00:00'));
    expect(l.groups.reduce((a, g) => a + g.themes.length, 0)).toBeGreaterThanOrEqual(60);
    expect(l.inSeason.map((t) => t.id)).toContain('christmas');
    expect(buildThemeList(new Date('2026-07-10T12:00:00')).inSeason.map((t) => t.id)).not.toContain('christmas');
  });
});

describe('Home rails', () => {
  const mk = (id: string, ids: string[]): Row => ({ id, title: id, layout: 'poster', items: ids.map((i) => ({ title: { ...titles[0]!, id: i, title: `T ${i}` } })) });
  it('a seasonal shelf keeps every title even when trending shows the same ones', () => {
    const shared = ['a', 'b', 'c', 'd', 'e', 'f'];
    const rows = balanceRows([mk('trending', shared), mk('season-christmas', shared), mk('trending2', shared), mk('x-other', shared)]);
    expect(rows.find((r) => r.id === 'season-christmas')?.items).toHaveLength(6);
  });
});

describe('natural queries say how they were read', () => {
  it('"90s sci-fi" carries "1990s · Sci-Fi" for the Showing line; a plain word carries none', () => {
    const page = (q: string) => {
      const cq = compileQuery(q);
      const hits = idx.search(cq, { prefix: true });
      const parsed = parseQuery(q);
      return buildSearchPage({ query: { q }, text: q, themes: [], libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library), upstreamMore: false, isNatural: parsed.isNatural, interpretation: parsed.isNatural ? describeQuery(parsed) : undefined });
    };
    expect(page('90s sci-fi').interpretation).toContain('1990s · Sci-Fi');
    expect(page('christmas').interpretation).toBeUndefined();
  });
});

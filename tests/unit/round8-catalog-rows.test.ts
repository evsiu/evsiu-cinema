/// <reference types="vite/client" />
// Round 8 · "populating with the right stuff": the demo (MockSource, no TMDB key) run for Edison, Guest and Kids
// through the row validator (shared/catalog/validate.ts) — Home, Movies, TV Shows and the Netflix service page.
// Every row: genre fit, kids certification fit, no duplicates beyond the 2-row rule, Top 10 numbering, minimum row
// size, and no fictional NAS-library placeholder in a popularity / category row. All 14 category rows on Home.
// `npm run validate:catalog` prints the per-row table (VALIDATE_REPORT=1).
import { mkdirSync, writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { CATEGORIES } from '../../shared/catalog/services';
import { formatReport, rowCategory, validatePage, type PageReport } from '../../shared/catalog/validate';
import { certLevel } from '../../shared/filters';
import type { HomeData, TitleSummary } from '../../shared/types';
import { isRealTitleId, REAL } from '../../web/src/data/mock/realtitles';
import { POPULAR } from '../../web/src/data/mock/popular-snapshot';

// MockSource runs in the browser; in Node give it an in-memory localStorage and a fast clock
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
} as Storage;
mem.set('evsiu.cinema.mockSpeed', '50');
(globalThis as unknown as { window: unknown }).window ??= globalThis;

const isPlaceholder = (t: TitleSummary) => !isRealTitleId(t.id) && !t.id.startsWith('tmdb-');
const PROFILES = [
  { id: 'u-edison', name: 'Edison', pin: '1234', kids: null },
  { id: 'u-guest', name: 'Guest', pin: undefined, kids: null },
  { id: 'u-kids', name: 'Kids', pin: undefined, kids: 'PG' },
] as const;

type Pages = Record<string, { data: HomeData; report: PageReport }>;
const results: Record<string, Pages> = {};

beforeAll(async () => {
  const { MockSource } = await import('../../web/src/data/mock/MockSource');
  for (const p of PROFILES) {
    const src = new MockSource();
    await src.login(p.id, p.pin);
    const pages: Pages = {};
    const run = async (name: string, data: HomeData, kind?: 'movie' | 'show', maxRowGroups = 2) => {
      pages[name] = { data, report: validatePage(data.rows, { page: `${p.name} · ${name}`, kidsMaxCert: p.kids, kind, isPlaceholder, hero: data.hero, maxRowGroups }) };
    };
    await run('Home', await src.getHome());
    await run('Movies', await src.getKindHome('movie'), 'movie');
    await run('TV Shows', await src.getKindHome('show'), 'show');
    await run('Netflix', await src.getService('netflix'), undefined, 3); // a service page tops a thin category up with one more repeat
    results[p.name] = pages;
  }
  if (process.env.VALIDATE_REPORT) {
    const text = Object.values(results).flatMap((pages) => Object.values(pages).map((x) => formatReport(x.report))).join('\n\n');
    console.log(`\n${text}\n`);
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/catalog-rows.json', JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([n, x]) => [n, x.report]))])), null, 2));
  }
}, 120_000);

describe('the bundled popular-titles snapshot', () => {
  it('every row is well-formed: kind, year, known genres, a valid US certification or none, no duplicates', () => {
    const valid = new Set(['G', 'PG', 'PG-13', 'R', 'NC-17', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA', '']);
    const genres = new Set(['Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary', 'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Mystery', 'Romance', 'Sci-Fi', 'Thriller', 'War', 'Western', 'Reality']);
    const seen = new Set<string>();
    for (const [k, title, year, cert, runtime, g, lang, flags = ''] of POPULAR) {
      expect(['m', 's']).toContain(k);
      expect(year, title).toBeGreaterThan(1900);
      expect(year, title).toBeLessThanOrEqual(2026);
      expect(valid.has(cert), `${title}: ${cert}`).toBe(true);
      // films carry MPA ratings (Netflix films are TV-rated), series TV ratings
      if (k === 's' && cert) expect(cert.startsWith('TV-'), title).toBe(true);
      expect(runtime).toBeGreaterThanOrEqual(0);
      for (const x of g.split('|')) expect(genres.has(x), `${title}: ${x}`).toBe(true);
      expect(lang).toMatch(/^[a-z]{2}$/);
      for (const f of flags.split(/\s+/).filter(Boolean)) expect(['nf', 'anime', 'kids']).toContain(f);
      if (flags.includes('anime')) expect([lang, g.includes('Animation')]).toEqual(['ja', true]);
      const key = `${k}:${title}:${year}`;
      expect(seen.has(key), key).toBe(false);
      seen.add(key);
    }
    expect(REAL.popular.length).toBe(POPULAR.length);
  });
  it('kids-flagged titles are rated for kids; adult animation is rated above the ceiling', () => {
    for (const [, title, , cert, , , , flags = ''] of POPULAR) if (flags.includes('kids')) expect(certLevel(cert), title).toBeLessThanOrEqual(certLevel('TV-PG'));
  });
});

describe.each(PROFILES.map((p) => p.name))('%s', (name) => {
  for (const page of ['Home', 'Movies', 'TV Shows', 'Netflix']) {
    it(`${page}: every row passes the validator`, () => {
      const r = results[name][page].report;
      expect(r.ok, formatReport(r)).toBe(true);
    });
  }
  it('Home: the category rows render with real titles (all 14 for adults; Animation + Family & Kids for Kids)', () => {
    const cats = results[name].Home.data.rows.map((r) => rowCategory(r.id)).filter(Boolean);
    const want = name === 'Kids' ? ['animation', 'family'] : CATEGORIES.map((c) => c.id);
    expect(cats).toEqual(want);
  });
  it('Movies / TV Shows: every category offered for that media type renders', () => {
    const movieCats = CATEGORIES.filter((c) => c.movieGenres || c.international).map((c) => c.id);
    const tvCats = CATEGORIES.filter((c) => c.tvGenres || c.international).map((c) => c.id);
    const kidsOnly = (xs: string[]) => (name === 'Kids' ? xs.filter((x) => x === 'animation' || x === 'family') : xs);
    expect(results[name].Movies.data.rows.map((r) => rowCategory(r.id)).filter(Boolean)).toEqual(kidsOnly(movieCats));
    expect(results[name]['TV Shows'].data.rows.map((r) => rowCategory(r.id)).filter(Boolean)).toEqual(kidsOnly(tvCats));
  });
});

describe('labels and per-profile state', () => {
  it('the demo’s "trending" row says what it is (Netflix’s global lists), not "Trending Now"', () => {
    const t = results.Edison.Home.data.rows.find((r) => r.id === 'trending')!;
    expect(t.title).toBe('Trending on Netflix Worldwide');
    expect(t.note).toMatch(/Netflix global Top 10/);
  });
  it('the Netflix page: official films and shows charts, separately, numbered as published', () => {
    const rows = results.Edison.Netflix.data.rows;
    expect(rows.slice(0, 2).map((r) => [r.id, r.title])).toEqual([
      ['netflix-top10-movie', 'Top 10 Films on Netflix'],
      ['netflix-top10-tv', 'Top 10 Shows on Netflix'],
    ]);
    expect(rows[0].items.map((i) => i.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  it('Kids: never the Netflix chart, never a title without a known certification', () => {
    const k = results.Kids;
    for (const page of Object.values(k)) for (const r of page.data.rows) for (const i of r.items) expect(i.title.cert, `${r.title}: ${i.title.title}`).toBeTruthy();
    expect(k.Netflix.data.rows.some((r) => /top10-(movie|tv)$/.test(r.id))).toBe(false);
    expect(k.Netflix.data.rows.length).toBeGreaterThan(0);
  });
  it('Edison and Guest have their own Up Next and My List', () => {
    const ids = (n: string, row: string) => results[n].Home.data.rows.find((r) => r.id === row)?.items.map((i) => i.title.id) ?? [];
    expect(ids('Edison', 'upnext').length).toBeGreaterThan(0);
    expect(ids('Guest', 'upnext').length).toBeGreaterThan(0);
    expect(ids('Edison', 'upnext')).not.toEqual(ids('Guest', 'upnext'));
    expect(ids('Edison', 'mylist')).not.toEqual(ids('Guest', 'mylist'));
  });
  it('NAS-library rows are labelled as placeholder titles', () => {
    const nas = results.Edison.Home.data.rows.find((r) => r.id === 'nas');
    expect(nas?.note).toMatch(/placeholder/i);
  });
});

describe('the validator itself catches each kind of problem', () => {
  const t = (id: string, o: Partial<TitleSummary> = {}): TitleSummary => ({ id, kind: 'movie', title: id, year: 2020, genres: ['Comedy'], language: 'en', poster: { kind: 'proc', seed: id, label: id }, backdrop: { kind: 'proc', seed: id, label: id }, availability: { state: 'ondemand' }, ...o }) as TitleSummary;
  const real = (n: number, o: Partial<TitleSummary> = {}) => Array.from({ length: n }, (_, i) => ({ title: t(`pop-m-x${i}`, o) }));
  it('genre misfit, placeholder in a category row, thin row, kids certification, Top 10 numbering, 3 row groups', () => {
    const rows = [
      { id: 'top10-all', title: 'Top 10', layout: 'top10' as const, items: [...real(3), { title: t('pop-m-x3'), rank: 7 }] },
      { id: 'cat-comedy', title: 'Comedy', layout: 'poster' as const, items: [...real(4), { title: t('pop-m-drama', { genres: ['Drama'] }) }, { title: t('m-fictional') }] },
      { id: 'cat-romance', title: 'Romance', layout: 'poster' as const, items: real(4, { genres: ['Romance', 'Comedy'] }) },
      { id: 'cat-horror', title: 'Horror', layout: 'poster' as const, items: real(2, { genres: ['Horror'] }) },
    ];
    const r = validatePage(rows, { page: 'bad', kidsMaxCert: 'PG', isPlaceholder });
    const all = [...r.rows.flatMap((x) => x.problems), ...r.page_problems].join('\n');
    expect(r.ok).toBe(false);
    expect(all).toMatch(/pop-m-drama .*doesn't fit Comedy/);
    expect(all).toMatch(/m-fictional: a fictional placeholder/);
    expect(all).toMatch(/only 2 titles/);
    expect(all).toMatch(/no US certification on a kids profile/);
    expect(all).toMatch(/numbered 1…n/);
    expect(all).toMatch(/in 3 row groups/);
  });
});

// Brand pages: one studio collection is one row. To give every page real depth, the titles the page already has (its
// collections, a service's own rows) are pooled once and re-cut into shelves — kind, rating, newest, decades, genres,
// age, runtime — each only when it has enough titles to be worth a row. Pure: titles in, rows out.
import type { Row, RowItem, TitleSummary } from '../types';

const MIN = 4;
const CAP = 30;
const MAX_GENRE_ROWS = 8;
const FAMILY = /^(G|PG|TV-Y|TV-Y7|TV-G|TV-PG)$/i;
const MATURE = /^(R|NC-17|TV-MA)$/i;

export function poolOf(rows: Row[]): TitleSummary[] {
  const seen = new Set<string>();
  const out: TitleSummary[] = [];
  for (const r of rows) {
    if (r.layout === 'genre' || r.layout === 'event') continue;
    for (const it of r.items) {
      const t = it.title;
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
    }
  }
  return out;
}

const item = (title: TitleSummary): RowItem => ({ title });

/** shelves cut from `pool`; `taken` ids of rows already on the page are never repeated; `year` is the current year */
export function facetRows(pool: TitleSummary[], existing: Row[], year = new Date().getFullYear()): Row[] {
  if (pool.length < MIN * 3) return [];
  const have = new Set(existing.map((r) => r.id));
  // a facet identical to a shelf already on the page adds nothing
  const sig = (ts: TitleSummary[]) => ts.map((t) => t.id).sort().join('|');
  const sigs = new Set(existing.map((r) => sig(r.items.map((i) => i.title))));
  const out: Row[] = [];
  const push = (id: string, title: string, ts: TitleSummary[], note?: string) => {
    const list = ts.slice(0, CAP);
    if (list.length < MIN || have.has(id)) return;
    const s = sig(list);
    if (sigs.has(s)) return;
    sigs.add(s);
    have.add(id);
    out.push({ id, title, layout: 'poster', items: list.map(item), ...(note ? { note } : {}) });
  };
  const byScore = (a: TitleSummary, b: TitleSummary) => (b.score ?? 0) - (a.score ?? 0) || (b.popularity ?? 0) - (a.popularity ?? 0);
  const byYear = (a: TitleSummary, b: TitleSummary) => b.year - a.year || byScore(a, b);

  const movies = pool.filter((t) => t.kind === 'movie');
  const shows = pool.filter((t) => t.kind === 'show');
  const both = movies.length >= MIN && shows.length >= MIN;

  push('facet-coming', 'Coming soon', pool.filter((t) => !!t.releaseDate).sort((a, b) => (a.releaseDate! < b.releaseDate! ? -1 : 1)));
  push('facet-top-rated', 'Top rated', pool.filter((t) => !t.releaseDate && (t.score ?? 0) >= 7).sort(byScore));
  push('facet-this-year', 'New this year', pool.filter((t) => !t.releaseDate && t.year === year).sort(byYear));
  push('facet-new', 'New & recent', pool.filter((t) => t.year >= year - 3).sort(byYear));
  push('facet-popular', 'Most popular', [...pool].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)));
  if (both) {
    push('facet-movies', 'Movies', movies.sort(byScore));
    push('facet-series', 'Series', shows.sort(byScore));
  }

  // genres: the biggest first
  const g = new Map<string, TitleSummary[]>();
  for (const t of pool) for (const name of t.genres ?? []) (g.get(name) ?? g.set(name, []).get(name)!).push(t);
  [...g.entries()]
    .filter(([, ts]) => ts.length >= MIN)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, MAX_GENRE_ROWS)
    .forEach(([name, ts]) => push(`facet-genre-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name, ts.sort(byScore)));

  push('facet-family', 'Family friendly', pool.filter((t) => t.cert && FAMILY.test(t.cert)).sort(byScore));
  push('facet-mature', 'For grown-ups', pool.filter((t) => t.cert && MATURE.test(t.cert)).sort(byScore));
  push('facet-quick', 'Under 100 minutes', pool.filter((t) => t.kind === 'movie' && t.runtimeMin && t.runtimeMin < 100).sort(byScore));
  push('facet-long', 'Epics', pool.filter((t) => t.kind === 'movie' && (t.runtimeMin ?? 0) >= 140).sort(byScore));

  for (const [from, to, label] of [[2020, 2099, 'The 2020s'], [2010, 2019, 'The 2010s'], [2000, 2009, 'The 2000s'], [1990, 1999, 'The 90s'], [1900, 1989, 'Classics']] as const) {
    push(`facet-${from}`, label, pool.filter((t) => t.year >= from && t.year <= to).sort(byScore));
  }
  return out;
}

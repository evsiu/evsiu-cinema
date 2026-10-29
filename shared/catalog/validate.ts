// Row validator: does every row on a page hold "the right stuff"? Used by tests (tests/unit/round8-catalog-rows.test.ts)
// and the report script (npm run validate:catalog) against the demo for Edison, Guest and Kids, and usable against any
// HomeData the BFF returns. Checks, per row:
//   · genre fit — a category row only holds titles of that category (Anime: Japanese animation; International:
//     original language not English);
//   · kind fit — the Movies page only films, the TV page only series;
//   · certification fit for a kids profile — every title has a KNOWN US certification within the ceiling;
//   · duplicates — none within a row; a title in at most 2 row groups across the popularity / category rows (all Top 10
//     rows count as one group);
//   · Top 10 numbering — ≤ 10 entries, ranks 1…10 strictly increasing; an official chart shows its published ranks;
//   · minimum row size — popularity / category rows have ≥ 4 titles;
//   · no placeholder (fictional NAS-library) titles in popularity / category rows.
import { certLevel } from '../filters';
import type { Row, TitleSummary } from '../types';
import { CATEGORIES } from './services';

export type RowKind = 'popularity' | 'category' | 'personal';

export interface RowReport {
  id: string;
  title: string;
  kind: RowKind;
  size: number;
  problems: string[];
}

export interface PageReport {
  page: string;
  rows: RowReport[];
  /** problems that aren't about one row (duplicates across rows, hero) */
  page_problems: string[];
  ok: boolean;
}

export interface ValidateOptions {
  page: string;
  /** a kids profile's ceiling (null for adults) */
  kidsMaxCert?: string | null;
  /** the Movies ('movie') / TV Shows ('show') page */
  kind?: 'movie' | 'show';
  /** fictional placeholder titles (the demo's NAS library) */
  isPlaceholder: (t: TitleSummary) => boolean;
  hero?: TitleSummary[];
  minRow?: number;
  maxRowGroups?: number;
}

/** evsiu genre names (TitleSummary.genres) a title needs to belong in a category row */
export const CATEGORY_GENRES: Record<string, string[]> = {
  action: ['Action', 'Adventure'],
  comedy: ['Comedy'],
  drama: ['Drama'],
  scifi: ['Sci-Fi', 'Fantasy'],
  thriller: ['Thriller', 'Mystery'],
  crime: ['Crime'],
  horror: ['Horror'],
  romance: ['Romance'],
  animation: ['Animation'],
  family: ['Family'],
  documentary: ['Documentary'],
  anime: ['Animation'],
  reality: ['Reality'],
};

const CAT_IDS = new Set(CATEGORIES.map((c) => c.id));

/** The category a row id speaks for (`cat-comedy`, `netflix-cat-comedy`), if any. */
export function rowCategory(id: string): string | undefined {
  const m = id.match(/(?:^|-)cat-([a-z]+)$/);
  return m && CAT_IDS.has(m[1]) ? m[1] : undefined;
}

export function rowKind(r: Row): RowKind {
  if (rowCategory(r.id)) return 'category';
  if (r.layout === 'top10' || /^(trending|new|top10-all)$/.test(r.id) || /^svc-/.test(r.id) || /-(new|popular-(movie|tv)|top10(-movie|-tv)?)$/.test(r.id)) return 'popularity';
  return 'personal';
}

export function fitsCategory(cat: string, t: TitleSummary): boolean {
  if (cat === 'international') return !!t.language && t.language !== 'en';
  if (cat === 'anime' && t.language !== 'ja') return false;
  if (cat === 'animation' && t.language === 'ja') return false; // anime has its own row
  const want = CATEGORY_GENRES[cat];
  return !!want && t.genres.some((g) => want.includes(g));
}

export function validatePage(rows: Row[], o: ValidateOptions): PageReport {
  const minRow = o.minRow ?? 4;
  const maxGroups = o.maxRowGroups ?? 2;
  const groups = new Map<string, Set<string>>();
  const out: RowReport[] = [];
  const ceiling = o.kidsMaxCert ? certLevel(o.kidsMaxCert) : undefined;
  const certProblem = (t: TitleSummary): string | undefined => {
    if (ceiling === undefined) return undefined;
    if (!t.cert) return `${t.title}: no US certification on a kids profile`;
    if (certLevel(t.cert) > ceiling) return `${t.title}: ${t.cert} above the kids ceiling ${o.kidsMaxCert}`;
    return undefined;
  };
  for (const r of rows) {
    const kind = rowKind(r);
    const problems: string[] = [];
    const titles = r.items.map((i) => i.title);
    const ids = titles.map((t) => t.id + (r.items.find((i) => i.title === t)?.episode?.id ?? ''));
    if (new Set(ids).size !== ids.length) problems.push('duplicate title within the row');
    for (const t of titles) {
      const c = certProblem(t);
      if (c) problems.push(c);
    }
    if (o.kind && kind !== 'personal') for (const t of titles) if (t.kind !== o.kind) problems.push(`${t.title}: a ${t.kind} on the ${o.kind === 'movie' ? 'Movies' : 'TV Shows'} page`);
    if (kind !== 'personal') {
      if (titles.length < minRow) problems.push(`only ${titles.length} titles (minimum ${minRow})`);
      for (const t of titles) if (o.isPlaceholder(t)) problems.push(`${t.title}: a fictional placeholder in a ${kind} row`);
      const g = r.layout === 'top10' ? 'top10' : r.id;
      for (const t of new Set(titles.map((x) => x.id))) groups.set(t, (groups.get(t) ?? new Set()).add(g));
    }
    const cat = rowCategory(r.id);
    if (cat) for (const t of titles) if (!fitsCategory(cat, t)) problems.push(`${t.title} (${t.genres.join('/') || 'no genres'}${cat === 'international' || cat === 'anime' ? `, ${t.language ?? '?'}` : ''}) doesn't fit ${r.title}`);
    if (r.layout === 'top10') {
      if (r.items.length > 10) problems.push(`${r.items.length} entries in a Top 10`);
      const ranks = r.items.map((i, n) => i.rank ?? n + 1);
      for (let n = 1; n < ranks.length; n++) if (ranks[n] <= ranks[n - 1]) problems.push(`rank ${ranks[n]} after ${ranks[n - 1]}`);
      if (ranks.some((x) => x < 1 || x > 10)) problems.push('a rank outside 1–10');
      const officialRow = !!r.service && /top10-(movie|tv)$/.test(r.id);
      if (officialRow) r.items.forEach((i, n) => {
        const pub = i.title.official?.[r.service!];
        if (pub !== undefined && pub !== ranks[n]) problems.push(`${i.title.title}: shown as #${ranks[n]}, published #${pub}`);
      });
      else if (ranks.some((x, n) => x !== n + 1)) problems.push('a ranked-by-popularity Top 10 must be numbered 1…n');
    }
    out.push({ id: r.id, title: r.title, kind, size: titles.length, problems });
  }
  const pageProblems: string[] = [];
  const byId = new Map(rows.flatMap((r) => r.items.map((i) => [i.title.id, i.title.title] as const)));
  for (const [id, g] of groups) if (g.size > maxGroups) pageProblems.push(`${byId.get(id)} is in ${g.size} row groups (${[...g].join(', ')}); at most ${maxGroups}`);
  for (const t of o.hero ?? []) {
    const c = certProblem(t);
    if (c) pageProblems.push(`hero: ${c}`);
  }
  return { page: o.page, rows: out, page_problems: pageProblems, ok: !pageProblems.length && out.every((r) => !r.problems.length) };
}

/** A plain-text table of a report (for the script and test logs). */
export function formatReport(p: PageReport): string {
  const lines = [`${p.ok ? 'PASS' : 'FAIL'}  ${p.page}`];
  for (const r of p.rows) lines.push(`  ${r.problems.length ? '✗' : '✓'} ${r.title.padEnd(40).slice(0, 40)} ${r.kind.padEnd(10)} ${String(r.size).padStart(3)}${r.problems.length ? `  — ${r.problems.slice(0, 3).join('; ')}${r.problems.length > 3 ? ` (+${r.problems.length - 3})` : ''}` : ''}`);
  for (const x of p.page_problems) lines.push(`  ✗ ${x}`);
  return lines.join('\n');
}

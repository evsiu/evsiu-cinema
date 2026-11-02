// The merge engine: reciprocal-rank fusion over ranked lists from every source (official Top 10s, per-service
// popularity, trending), with quality penalties, a freshness boost, dedupe by TMDB id, provider/rank bookkeeping for
// badges, and diversity rules. Pure and deterministic — unit- and property-tested (tests/unit/merge.test.ts).

export type MediaKind = 'movie' | 'tv';

/** One title as a source sees it. `key` is the dedupe key: `movie:<tmdbId>` / `tv:<tmdbId>`, or `t:<normalized title>` for unmatched official entries. */
export interface Candidate<D = unknown> {
  key: string;
  kind: MediaKind;
  tmdbId?: number;
  title: string;
  /** ISO date (release / first air) */
  date?: string;
  popularity?: number;
  voteCount?: number;
  voteAverage?: number;
  language?: string;
  adult?: boolean;
  hasPoster: boolean;
  /** collection / franchise id for the diversity cap */
  collection?: string;
  genreIds?: number[];
  /** US certification when the source knows it (G…NC-17 / TV-Y…TV-MA); kids rows require it for un-filtered lists */
  cert?: string;
  /** position on a published chart (kept when unmatched entries are left out, so "No. 4" stays No. 4) */
  chartRank?: number;
  /** opaque payload carried through (the upstream result, for mapping to a TitleSummary) */
  data?: D;
}

export interface SourceList<D = unknown> {
  /** e.g. `netflix-top10`, `svc:max`, `trending` */
  source: string;
  weight: number;
  /** the service this list speaks for (for "Popular on Max" badges) */
  service?: string;
  /** an official chart (records "#3 on Netflix") */
  official?: boolean;
  items: Candidate<D>[];
}

export interface MergeOptions {
  now: Date;
  floors?: { movie: number; tv: number };
  /** languages that are not penalised (default ['en']) */
  languages?: string[];
  /** English by default: a title in a language that is not in `languages` is left out (not just demoted) */
  strictLanguage?: boolean;
  /** the row is "International": non-English is preferred instead of penalised */
  international?: boolean;
  /** RRF constant (default 60) */
  k?: number;
  freshDays?: number;
  freshBoost?: number;
  maxPerCollection?: number;
  limit?: number;
  /** keys that may not appear (already used enough elsewhere on the page) */
  exclude?: ReadonlySet<string>;
  /** keep only items passing this filter (kind, category, kids certification …) */
  filter?: (c: Candidate) => boolean;
}

export interface Merged<D = unknown> extends Candidate<D> {
  score: number;
  /** services whose lists contain it, best rank first */
  providers: string[];
  /** rank per source (1-based) */
  ranks: Record<string, number>;
  /** official chart positions, e.g. { netflix: 3 } */
  official: Record<string, number>;
}

const PENALTY = { lowVotes: 0.55, noPoster: 0.3, language: 0.6 } as const;

const DAY = 86_400_000;

/** Quality multiplier for one candidate (adult = 0: never shown). */
export function quality(c: Candidate, o: MergeOptions): number {
  if (c.adult) return 0;
  const floors = o.floors ?? { movie: 300, tv: 150 };
  let m = 1;
  if (c.voteCount !== undefined && c.voteCount < floors[c.kind]) m *= PENALTY.lowVotes;
  if (!c.hasPoster) m *= PENALTY.noPoster;
  const langs = o.languages ?? ['en'];
  if (c.language) {
    const native = langs.includes(c.language);
    // English by default: a title in another original language is left out of every normal row (it is not just ranked
    // lower); International rows want the opposite and only demote English
    if (o.international) {
      if (native) m *= PENALTY.language;
    } else if (!native) {
      if (o.strictLanguage) return 0;
      m *= PENALTY.language;
    }
  }
  return m;
}

export function freshness(c: Candidate, o: MergeOptions): number {
  if (!c.date) return 1;
  const t = Date.parse(c.date);
  if (!Number.isFinite(t)) return 1;
  const age = (o.now.getTime() - t) / DAY;
  return age >= 0 && age < (o.freshDays ?? 120) ? o.freshBoost ?? 1.15 : 1;
}

/**
 * Reciprocal-rank fusion: score = Σ weight_s / (k + rank_s), × quality × freshness. Ties break by key, so the result
 * depends only on the input lists, never on object identity or iteration order of equal scores.
 */
export function fuse<D>(lists: SourceList<D>[], o: MergeOptions): Merged<D>[] {
  const k = o.k ?? 60;
  const acc = new Map<string, { c: Candidate<D>; raw: number; ranks: Record<string, number>; prov: [string, number][]; official: Record<string, number> }>();
  // deterministic list order: by source name
  const ordered = [...lists].sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  for (const l of ordered) {
    const seen = new Set<string>();
    let rank = 0;
    for (const c of l.items) {
      if (!c || seen.has(c.key)) continue; // a source lists a title once (its best rank)
      seen.add(c.key);
      rank++;
      let e = acc.get(c.key);
      if (!e) acc.set(c.key, (e = { c, raw: 0, ranks: {}, prov: [], official: {} }));
      else e.c = richer(e.c, c);
      e.raw += l.weight / (k + rank);
      e.ranks[l.source] = rank;
      if (l.service) e.prov.push([l.service, rank]);
      if (l.official && l.service) e.official[l.service] = Math.min(e.official[l.service] ?? Infinity, rank);
    }
  }
  const out: Merged<D>[] = [];
  for (const [key, e] of acc) {
    if (o.exclude?.has(key)) continue;
    if (o.filter && !o.filter(e.c)) continue;
    const q = quality(e.c, o);
    if (q <= 0) continue;
    const providers = [...new Map(e.prov.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([s]) => [s, s])).keys()];
    out.push({ ...e.c, score: e.raw * q * freshness(e.c, o), providers, ranks: e.ranks, official: e.official });
  }
  out.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return diversify(out, o.maxPerCollection ?? 2, o.limit ?? 40);
}

/** Keep the richer record of two views of the same title (one with a poster / more fields wins). */
function richer<D>(a: Candidate<D>, b: Candidate<D>): Candidate<D> {
  const score = (c: Candidate<D>) => (c.hasPoster ? 4 : 0) + (c.tmdbId ? 2 : 0) + (c.voteCount !== undefined ? 1 : 0) + (c.data !== undefined ? 1 : 0);
  return score(b) > score(a)
    ? { ...b, collection: b.collection ?? a.collection, genreIds: b.genreIds ?? a.genreIds, cert: b.cert ?? a.cert }
    : { ...a, collection: a.collection ?? b.collection, genreIds: a.genreIds ?? b.genreIds, cert: a.cert ?? b.cert };
}

/** ≤ `perCollection` titles from one collection/franchise per row; order preserved; at most `limit` items. */
export function diversify<T extends { collection?: string }>(xs: T[], perCollection: number, limit: number): T[] {
  const n = new Map<string, number>();
  const out: T[] = [];
  for (const x of xs) {
    if (out.length >= limit) break;
    if (x.collection) {
      const c = n.get(x.collection) ?? 0;
      if (c >= perCollection) continue;
      n.set(x.collection, c + 1);
    }
    out.push(x);
  }
  return out;
}

/**
 * Page-level diversity: a title appears in at most `maxRows` rows of a page (default 2: a Top 10 + one category);
 * earlier rows win. Rows are processed in order; `minPerRow` keeps a row from being emptied below a useful size by
 * dropping it entirely instead (returns null).
 */
export class PagePlanner {
  /** key → the row groups it already appears in (rows of one group, e.g. the Top 10 rows, count once) */
  private uses = new Map<string, Set<string>>();
  private n = 0;
  constructor(private maxRows = 2, private minPerRow = 4, private fullRow = 0, private extraRows = 1) {}
  take<T extends { key: string }>(xs: T[], limit = 20, group?: string): T[] | null {
    const g = group ?? `row-${this.n++}`;
    const out: T[] = [];
    for (const x of xs) {
      if (out.length >= limit) break;
      const u = this.uses.get(x.key);
      if (u && !u.has(g) && u.size >= this.maxRows) continue;
      if (out.some((y) => y.key === x.key)) continue;
      out.push(x);
    }
    // a category must not be a handful of titles just because earlier rows used them: top it up with titles already shown
    // (one row beyond the usual cap, service pages only) until it has a real shelf's worth
    if (out.length < this.fullRow && out.length < limit) {
      for (const x of xs) {
        if (out.length >= Math.min(this.fullRow, limit)) break;
        if (out.some((y) => y.key === x.key)) continue;
        const u = this.uses.get(x.key);
        if (u && !u.has(g) && u.size >= this.maxRows + this.extraRows) continue;
        out.push(x);
      }
    }
    if (out.length < this.minPerRow) return null;
    for (const x of out) {
      const u = this.uses.get(x.key) ?? new Set<string>();
      u.add(g);
      this.uses.set(x.key, u);
    }
    return out;
  }
  /**
   * Per-service rows ("Popular on Netflix") are capped like every other row (a title in at most `maxRows` row groups),
   * titles not shown yet on the page come first, and the row is hidden unless it brings at least `minFresh` titles
   * that are new to the page — a service row that only repeats the categories above it is noise.
   */
  takeFresh<T extends { key: string }>(xs: T[], limit = 20, minFresh = this.minPerRow): T[] | null {
    const seen = new Set<string>();
    const uniq = xs.filter((x) => !seen.has(x.key) && seen.add(x.key));
    const fresh = uniq.filter((x) => !this.uses.has(x.key));
    if (fresh.length < minFresh) return null;
    const used = uniq.filter((x) => this.uses.has(x.key) && this.uses.get(x.key)!.size < this.maxRows);
    return this.take([...fresh, ...used], limit);
  }
  /** number of row groups a key appears in */
  count(key: string): number {
    return this.uses.get(key)?.size ?? 0;
  }
}

/** An official chart as published (order kept, no penalties; adult titles still dropped). */
export function chart<D>(source: string, service: string, items: Candidate<D>[]): Merged<D>[] {
  const seen = new Set<string>();
  const out: Merged<D>[] = [];
  for (const c of items) {
    if (!c || c.adult || seen.has(c.key)) continue;
    seen.add(c.key);
    const rank = c.chartRank ?? out.length + 1;
    out.push({ ...c, score: 1 / rank, providers: [service], ranks: { [source]: rank }, official: { [service]: rank } });
  }
  return out;
}

/** "Popular on Max · Hulu" / "#3 on Netflix" — official chart positions win; at most two services named. */
export function providerBadge(m: { providers?: string[]; official?: Record<string, number> }, label: (id: string) => string): string | undefined {
  const off = Object.entries(m.official ?? {}).sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
  if (off.length) return `#${off[0][1]} on ${label(off[0][0])}`;
  const p = (m.providers ?? []).slice(0, 2).map(label);
  return p.length ? `Popular on ${p.join(' · ')}` : undefined;
}

// The search engine: one in-memory inverted index over everything a title can be found by (title, original title, tagline, overview,
// genres, tags, TMDB keywords, studios / networks, cast + director, collection), with prefix, typo-tolerant, plural/stem and synonym
// matching, and the theme taxonomy (christmas → xmas, santa, nativity ...). Pure: the BFF builds it from the Jellyfin library + obtainable
// titles, the demo builds it from its catalogue, the tests drive it directly. No title is dropped for a missing image or date.
import type { TitleSummary } from '../types';
import { allowedTypos, editDistance, fuzzyScore } from './fuzzy';
import { fold, queryTerms, words } from './text';
import { leftover, matchThemes, themeTerms, THEMES, type ThemeDef, type ThemeHit } from './themes';

export const FIELD = { title: 1, orig: 2, tags: 4, keywords: 8, genres: 16, collection: 32, studios: 64, people: 128, tagline: 256, overview: 512 } as const;
export type FieldName = keyof typeof FIELD;
const WEIGHT: Record<FieldName, number> = { title: 10, orig: 7, tags: 6, keywords: 6, genres: 4, collection: 5, studios: 4, people: 4, tagline: 3, overview: 2 };
const FIELD_NAMES = Object.keys(FIELD) as FieldName[];
/** the fields a "weak" theme word may match in: never a long overview alone */
const WEAK_MASK = FIELD.title | FIELD.orig | FIELD.tags | FIELD.keywords | FIELD.collection;
/** where a word that only resembles the query (a prefix while typing, a typo) may match: names, never an overview ("marvel" is not "marvelous" in a plot summary) */
const LOOSE_MASK = FIELD.title | FIELD.orig | FIELD.people | FIELD.collection;
/** fields that alone never make a multi-word query match unless the words appear there as the phrase typed */
const PROSE = FIELD.overview | FIELD.tagline | FIELD.genres;

export interface SearchDoc {
  id: string;
  kind: 'movie' | 'show';
  title: string;
  originalTitle?: string;
  tagline?: string;
  overview?: string;
  genres: string[];
  tags?: string[];
  keywords?: string[];
  studios?: string[];
  people?: string[];
  collection?: string;
  /** ISO origin / production countries, when known (library titles: Jellyfin's production locations) */
  countries?: string[];
  /** ids of themes TMDB itself put the title in (found through the theme's keyword): they qualify without any word matching */
  themes?: string[];
  year: number;
  /** in the library (playable now) vs only obtainable through the services */
  library: boolean;
  popularity?: number;
  /** what the UI gets back */
  ref: TitleSummary;
}

export interface Hit {
  doc: SearchDoc;
  score: number;
  /** the fields that matched ("title", "overview", "tags" ...) */
  fields: FieldName[];
  /** the theme(s) the title matched through */
  themes: string[];
}

interface Alt {
  terms: string[];
  fieldMask: number;
  boost: number;
  theme?: string;
}
interface Clause {
  alts: Alt[];
  /** themes whose genre / TMDB-keyword membership alone qualifies a title for this clause */
  themes: ThemeDef[];
  raw: string;
}
export interface CompiledQuery {
  q: string;
  folded: string;
  clauses: Clause[];
  themes: ThemeHit[];
  terms: string[];
}

const ALL = 0xffff;

/** a clause that matches a title for a theme: its strong words anywhere, its weak words in titles / tags / keywords, its genre / TMDB keyword membership */
function themeClause(theme: ThemeDef, own: string[]): Clause {
  const { strong, weak } = themeTerms(theme);
  const alts: Alt[] = [
    ...strong.map((t) => ({ terms: t, fieldMask: ALL, boost: 1, theme: theme.id })),
    ...weak.map((t) => ({ terms: t, fieldMask: WEAK_MASK, boost: 0.7, theme: theme.id })),
  ];
  if (own.length) alts.push({ terms: own, fieldMask: ALL, boost: 1.25 });
  return { alts, themes: [theme], raw: theme.label };
}

/** the query that lists a theme's landing page */
export function compileTheme(theme: ThemeDef): CompiledQuery {
  return { q: theme.label, folded: '', clauses: [themeClause(theme, [])], themes: [{ theme, score: 1, covers: [] }], terms: [] };
}

export function compileQuery(q: string, opts: { themes?: boolean } = {}): CompiledQuery {
  const folded = fold(q);
  const themes = opts.themes === false ? [] : matchThemes(q).filter((h) => h.score >= 0.55);
  const clauses: Clause[] = [];
  const terms = queryTerms(q);
  const covered = new Set<string>();
  for (const h of themes) {
    if (h.score < 0.8 && themes.some((o) => o !== h && o.score >= 0.8 && o.score > h.score)) continue; // a weaker prefix / typo guess never rides along a sure match
    // what was typed is always an alternative of its own, and ranks above the theme's expansions
    clauses.push(themeClause(h.theme, h.covers.length ? h.covers : terms));
    for (const c of h.covers) covered.add(c);
  }
  const rest = themes.length ? leftover(q, [...covered]) : terms;
  for (const w of rest) clauses.push({ alts: [{ terms: [w], fieldMask: ALL, boost: 1 }], themes: [], raw: w });
  return { q, folded, clauses, themes, terms };
}

interface Posting {
  doc: number;
  mask: number;
}

export class SearchIndex {
  docs: SearchDoc[] = [];
  private post = new Map<string, Posting[]>();
  private vocabSorted: string[] | null = null;
  private byFirst: Map<string, string[]> | null = null;
  private ids = new Map<string, number>();
  /** unstemmed words of titles / people / tags for "did you mean" */
  private raw = new Set<string>();
  private foldedTitles: string[] = [];

  constructor(docs: SearchDoc[] = []) {
    this.add(docs);
  }

  get size(): number {
    return this.docs.length;
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  get(id: string): SearchDoc | undefined {
    const i = this.ids.get(id);
    return i === undefined ? undefined : this.docs[i];
  }

  /** adds docs; an id already indexed is skipped (add the library copies first: they win over an obtainable copy of the same title) */
  add(docs: SearchDoc[]): void {
    for (const d of docs) {
      if (this.ids.has(d.id)) continue;
      const i = this.docs.push(d) - 1;
      this.ids.set(d.id, i);
      this.index(d, i);
    }
    this.vocabSorted = null;
    this.byFirst = null;
  }

  private index(d: SearchDoc, i: number): void {
    const put = (text: string | string[] | undefined, mask: number, raw = false) => {
      if (!text) return;
      const parts = Array.isArray(text) ? text : [text];
      for (const part of parts) {
        for (const w of words(part)) {
          const list = this.post.get(w);
          if (!list) this.post.set(w, [{ doc: i, mask }]);
          else {
            const last = list[list.length - 1];
            if (last && last.doc === i) last.mask |= mask;
            else list.push({ doc: i, mask });
          }
        }
        if (raw) for (const w of fold(part).split(' ')) if (w.length > 2) this.raw.add(w);
      }
    };
    put(d.title, FIELD.title, true);
    put(d.originalTitle, FIELD.orig, true);
    put(d.tags, FIELD.tags, true);
    put(d.keywords, FIELD.keywords, true);
    put(d.genres, FIELD.genres, true);
    put(d.collection, FIELD.collection, true);
    put(d.studios, FIELD.studios, true);
    put(d.people, FIELD.people, true);
    put(d.tagline, FIELD.tagline);
    put(d.overview, FIELD.overview);
    this.foldedTitles[i] = fold(d.title);
  }

  private vocab(): string[] {
    if (!this.vocabSorted) this.vocabSorted = [...this.post.keys()].sort();
    return this.vocabSorted;
  }
  private firstBuckets(): Map<string, string[]> {
    if (!this.byFirst) {
      this.byFirst = new Map();
      for (const w of this.post.keys()) {
        const k = w[0]!;
        const l = this.byFirst.get(k);
        if (l) l.push(w);
        else this.byFirst.set(k, [w]);
      }
    }
    return this.byFirst;
  }

  /** vocabulary words a query word can mean, with the match quality: exact 1, prefix 0.75, one/two typos 0.55 */
  private expand(term: string, prefix: boolean, typos = true): [string, number][] {
    const out: [string, number][] = [];
    if (this.post.has(term)) out.push([term, 1]);
    if (prefix && term.length >= 3) {
      const v = this.vocab();
      let lo = 0;
      let hi = v.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (v[mid]! < term) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo, n = 0; i < v.length && v[i]!.startsWith(term) && n < 150; i++, n++) if (v[i] !== term) out.push([v[i]!, 0.75 - Math.min(0.15, (v[i]!.length - term.length) * 0.02)]);
    }
    if (typos && term.length >= 5 && !out.some(([, q]) => q === 1)) {
      const max = allowedTypos(term.length);
      for (const w of this.firstBuckets().get(term[0]!) ?? []) {
        if (Math.abs(w.length - term.length) > max) continue;
        const d = editDistance(term, w, max);
        if (d > 0 && d <= max) out.push([w, 0.55 - 0.05 * (d - 1)]);
      }
    }
    return out;
  }

  /** doc index → { best weighted score, fields } for one query word */
  private term(term: string, fieldMask: number, prefix: boolean, typos = true): Map<number, { s: number; mask: number }> {
    const m = new Map<number, { s: number; mask: number }>();
    for (const [w, q] of this.expand(term, prefix, typos)) {
      const fm = q < 1 ? fieldMask & LOOSE_MASK : fieldMask;
      for (const p of this.post.get(w) ?? []) {
        const mask = p.mask & fm;
        if (!mask) continue;
        let best = 0;
        for (const f of FIELD_NAMES) if (mask & FIELD[f]) best = Math.max(best, WEIGHT[f]);
        const cur = m.get(p.doc);
        const s = best * q;
        if (!cur) m.set(p.doc, { s, mask });
        else {
          if (s > cur.s) cur.s = s;
          cur.mask |= mask;
        }
      }
    }
    return m;
  }

  private alt(a: Alt, prefix0: boolean): Map<number, { s: number; mask: number }> {
    // a theme's own words match as written: "christmas" is not every title with "Eve..." in its name or a Caroline in the cast
    // (only the words typed may be half-typed)
    const prefix = prefix0 && !a.theme;
    if (a.terms.length === 1) {
      const m = this.term(a.terms[0]!, a.fieldMask, prefix, !a.theme);
      for (const v of m.values()) v.s *= a.boost;
      return m;
    }
    // several words: every one must be there (any fields), the weakest one sets the strength; a phrase in the title ranks higher in score()
    let acc: Map<number, { s: number; mask: number }> | null = null;
    for (const t of a.terms) {
      const m = this.term(t, a.fieldMask, prefix, !a.theme);
      if (!acc) acc = m;
      else {
        const next = new Map<number, { s: number; mask: number }>();
        for (const [d, v] of acc) {
          const o = m.get(d);
          if (o) next.set(d, { s: Math.min(v.s, o.s), mask: v.mask | o.mask });
        }
        acc = next;
      }
      if (!acc.size) return acc;
    }
    for (const v of acc!.values()) v.s *= a.boost;
    return acc!;
  }

  /**
   * Every title matching ALL the query's clauses (a clause is a word, or a theme with its alternatives), best first. With no result and several
   * clauses it relaxes to "most of the words". `limit` (default none) is applied after ranking; the total is always the full match count.
   */
  search(q: string | CompiledQuery, opts: { themes?: boolean; filter?: (d: SearchDoc) => boolean; prefix?: boolean; relax?: boolean } = {}): Hit[] {
    const cq = typeof q === 'string' ? compileQuery(q, opts) : q;
    if (!cq.clauses.length) return [];
    const prefix = opts.prefix !== false;
    const per = cq.clauses.map((c) => {
      const m = new Map<number, { s: number; mask: number; themes: Set<string> }>();
      for (const a of c.alts) {
        for (const [d, v] of this.alt(a, prefix)) {
          const cur = m.get(d);
          if (!cur) m.set(d, { s: v.s, mask: v.mask, themes: new Set(a.theme ? [a.theme] : []) });
          else {
            if (v.s > cur.s) cur.s = v.s;
            cur.mask |= v.mask;
            if (a.theme) cur.themes.add(a.theme);
          }
        }
      }
      // genre / TMDB-keyword membership: qualifies a title for a theme clause without any matching word
      for (const th of c.themes) {
        const gset = new Set((th.genres ?? []).map((g) => g.toLowerCase()));
        this.docs.forEach((d, i) => {
          const viaLang = !!th.nonEnglish && !!d.ref.language && d.ref.language !== 'en' && d.ref.language !== 'xx';
          const viaTmdb = d.themes?.includes(th.id) || viaLang;
          const viaGenre = gset.size > 0 && d.genres.some((g) => gset.has(g.toLowerCase()));
          if (!viaTmdb && !(viaGenre && th.genreOnly)) return;
          const s = viaTmdb ? WEIGHT.keywords * 0.9 : WEIGHT.genres * 0.6;
          const cur = m.get(i);
          if (!cur) m.set(i, { s, mask: viaTmdb ? FIELD.keywords : FIELD.genres, themes: new Set([th.id]) });
          else {
            cur.s = Math.max(cur.s, s);
            cur.themes.add(th.id);
          }
        });
      }
      return m;
    });
    const rank = (need: number): Hit[] => {
      const count = new Map<number, number>();
      for (const m of per) for (const d of m.keys()) count.set(d, (count.get(d) ?? 0) + 1);
      const hits: Hit[] = [];
      for (const [i, n] of count) {
        if (n < need) continue;
        const doc = this.docs[i]!;
        if (opts.filter && !opts.filter(doc)) continue;
        let s = 0;
        let mask = 0;
        const th = new Set<string>();
        for (const m of per) {
          const v = m.get(i);
          if (!v) continue;
          s += v.s;
          mask |= v.mask;
          for (const t of v.themes) th.add(t);
        }
        // "star wars" in a plot summary means the phrase, not "a star" somewhere and "a war" elsewhere
        if (cq.terms.length > 1 && !th.size && !(mask & ~PROSE)) {
          const prose = ` ${fold(`${doc.overview ?? ''} ${doc.tagline ?? ''}`)} `;
          if (!prose.includes(` ${cq.folded} `)) continue;
        }
        s *= n / per.length;
        const ft = this.foldedTitles[i] ?? '';
        if (ft === cq.folded) s += 60;
        else if (ft.startsWith(cq.folded) && cq.folded.length >= 2) s += 28;
        else if (cq.folded.length >= 3 && ft.includes(cq.folded)) s += 14;
        if (doc.library) s += 2;
        s += Math.min(3, Math.log10(1 + (doc.popularity ?? 0)));
        hits.push({ doc, score: s, fields: FIELD_NAMES.filter((f) => mask & FIELD[f]), themes: [...th] });
      }
      return hits.sort((a, b) => b.score - a.score || (b.doc.popularity ?? 0) - (a.doc.popularity ?? 0) || b.doc.year - a.doc.year || a.doc.title.localeCompare(b.doc.title));
    };
    let hits = rank(per.length);
    if (!hits.length && per.length > 1 && opts.relax !== false) hits = rank(Math.ceil(per.length / 2));
    return hits;
  }

  /** "Did you mean": each unknown query word replaced by the closest known word (titles, people, tags, genres) */
  didYouMean(q: string): string | null {
    const ws = fold(q).split(' ').filter(Boolean);
    let changed = false;
    const out = ws.map((w) => {
      if (w.length <= 3 || /^\d/.test(w) || this.raw.has(w) || this.post.has(words(w)[0] ?? w)) return w;
      let best = w;
      let bd = allowedTypos(w.length) + 1;
      for (const c of this.raw) {
        if (Math.abs(c.length - w.length) > 2 || c[0] !== w[0]) continue;
        const d = editDistance(w, c, bd);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (best !== w) changed = true;
      return best;
    });
    return changed ? out.join(' ') : null;
  }
}

/** themes to offer when a search finds little: those whose name / aliases resemble the query, then the matched themes' relatives */
export function suggestThemes(q: string, limit = 8, matched: ThemeDef[] = []): ThemeDef[] {
  const out = new Map<string, number>();
  for (const m of matched) for (const r of m.related ?? []) out.set(r, (out.get(r) ?? 0) + 0.6);
  for (const t of THEMES) {
    const s = Math.max(fuzzyScore(q, t.label), ...t.aliases.map((a) => fuzzyScore(q, a)), ...words(q).map((w) => (t.strong.some((x) => fold(x) === w) ? 0.7 : 0)));
    if (s >= 0.5) out.set(t.id, Math.max(out.get(t.id) ?? 0, s));
  }
  return [...out.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => THEMES.find((t) => t.id === id)!)
    .filter((t) => t && !matched.some((m) => m.id === t.id))
    .slice(0, limit);
}

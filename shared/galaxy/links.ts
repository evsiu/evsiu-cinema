// The galaxy's links: for every title, the K titles most related to it, each with the reason.
//
// The same method that won the offline test (11 Dec 2026, TMDB 5000 × MovieLens, hit@10 0.547 vs 0.08-0.11 for plot-text
// embeddings): co-likes (TMDB recommendations, both directions) plus a cosine over rare shared facts (keywords, people,
// the film series, a non-English original language), never across the gates (animation / live action, documentary /
// fiction, kids / grown-up, unscripted / scripted). Pure and deterministic (tests/unit/galaxy-links.test.ts).
import type { GLink, GTitle, LinkWhy } from './types';

const ANIMATION = 16;
const DOCUMENTARY = 99;
const FAMILY = 10751;
const KIDS = 10762;
const UNSCRIPTED = new Set([10763, 10764, 10766, 10767]);

/** the gate class of a title: two titles may only link when their classes are equal */
export function gateClass(genres: readonly number[]): number {
  let c = 0;
  for (const g of genres) {
    if (g === ANIMATION) c |= 1;
    else if (g === DOCUMENTARY) c |= 2;
    else if (g === FAMILY || g === KIDS) c |= 4;
    else if (UNSCRIPTED.has(g)) c |= 8;
  }
  return c;
}

export interface LinkOptions {
  /** links kept per title */
  k?: number;
  /** weight of the shared-facts cosine next to co-likes (1) */
  cosine?: number;
  /** a feature carried by more than this share of titles is too common to say anything ("based on novel or book") */
  maxShare?: number;
}

export const LINK_DEFAULTS: Required<LinkOptions> = { k: 12, cosine: 0.6, maxShare: 0.02 };

type Feature = { f: number; w: number; kind: 0 | 1 | 2 | 3; ref: number };

// feature ids: keyword, person, collection, language live in separate ranges of one number space
const F_KW = 0, F_PP = 1, F_COLL = 2, F_LANG = 3;
const fid = (kind: number, id: number) => id * 4 + kind;

/**
 * links[i] = the titles most related to titles[i], best first. Runs in O(sum of posting lengths): a feature on more than
 * maxShare of all titles is never walked.
 */
export function buildLinks(titles: readonly GTitle[], opt: LinkOptions = {}): GLink[][] {
  const o = { ...LINK_DEFAULTS, ...opt };
  const n = titles.length;
  const index = new Map<number, number>();
  titles.forEach((t, i) => index.set(t.key, i));
  const gate = titles.map((t) => gateClass(t.g));

  // features per title and their document frequency
  const raw: number[][] = titles.map((t) => {
    const fs: number[] = [];
    for (const k of t.kw) fs.push(fid(F_KW, k));
    for (const p of t.pp.slice(0, 8)) fs.push(fid(F_PP, p));
    if (t.c) fs.push(fid(F_COLL, t.c));
    if (t.l && t.l !== 'en') fs.push(fid(F_LANG, langCode(t.l)));
    return [...new Set(fs)];
  });
  const df = new Map<number, number>();
  for (const fs of raw) for (const f of fs) df.set(f, (df.get(f) ?? 0) + 1);
  const maxDf = Math.max(50, Math.floor(n * o.maxShare));
  const feats: Feature[][] = raw.map((fs) => {
    const out: Feature[] = [];
    for (const f of fs) {
      const d = df.get(f)!;
      if (d < 2) continue;
      const kind = (f % 4) as 0 | 1 | 2 | 3;
      // a film series is a stronger tie than any keyword; a language is a weak one
      const boost = kind === F_COLL ? 2 : kind === F_LANG ? 0.5 : kind === F_PP ? 1.1 : 1;
      out.push({ f, w: Math.log(n / d) * boost, kind, ref: Math.floor(f / 4) });
    }
    const norm = Math.hypot(...out.map((x) => x.w)) || 1;
    for (const x of out) x.w /= norm;
    return out;
  });
  const postings = new Map<number, { i: number; w: number }[]>();
  feats.forEach((fs, i) => {
    for (const x of fs) {
      if ((df.get(x.f) ?? 0) > maxDf) continue;
      let p = postings.get(x.f);
      if (!p) postings.set(x.f, (p = []));
      p.push({ i, w: x.w });
    }
  });

  // co-likes, both directions: TMDB's first recommendation counts 1, its 20th about 0.5
  const colike: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  titles.forEach((t, i) => {
    t.rec.forEach((key, r) => {
      const j = index.get(key);
      if (j === undefined || j === i) return;
      const w = 1 - Math.min(r, 19) / 38;
      colike[i]!.set(j, (colike[i]!.get(j) ?? 0) + w);
      colike[j]!.set(i, (colike[j]!.get(i) ?? 0) + w);
    });
  });

  const out: GLink[][] = new Array(n);
  const acc = new Float64Array(n);
  const best = new Int32Array(n).fill(-1);
  const bestW = new Float64Array(n);
  const touched: number[] = [];
  for (let i = 0; i < n; i++) {
    const fi = feats[i]!;
    for (const x of fi) {
      const p = postings.get(x.f);
      if (!p) continue;
      for (const y of p) {
        if (y.i === i) continue;
        const c = x.w * y.w;
        if (acc[y.i] === 0) touched.push(y.i);
        acc[y.i] += c;
        if (c > bestW[y.i]!) {
          bestW[y.i] = c;
          best[y.i] = x.f;
        }
      }
    }
    for (const j of colike[i]!.keys()) if (acc[j] === 0) touched.push(j), (acc[j] = 1e-12);
    const cands: GLink[] = [];
    for (const j of touched) {
      if (gate[j] === gate[i]) {
        const cl = colike[i]!.get(j) ?? 0;
        const cs = acc[j]! > 1e-9 ? acc[j]! : 0;
        // a cosine alone must share more than one weak fact; one shared actor is not a link
        if (cl > 0 || cs >= 0.12) {
          const s = Math.min(cl, 1.5) + o.cosine * cs + sharedGenreBonus(titles[i]!, titles[j]!);
          cands.push({ to: j, w: s, ...why(cl, o.cosine * cs, best[j]!) });
        }
      }
      acc[j] = 0;
      bestW[j] = 0;
      best[j] = -1;
    }
    touched.length = 0;
    cands.sort((a, b) => b.w - a.w || titles[a.to]!.key - titles[b.to]!.key);
    const top = cands.slice(0, o.k);
    const max = top[0]?.w ?? 1;
    for (const l of top) l.w = Math.round((l.w / max) * 1000) / 1000;
    out[i] = top;
  }
  return out;
}

function sharedGenreBonus(a: GTitle, b: GTitle): number {
  if (!a.g.length || !b.g.length) return 0;
  let s = 0;
  for (const g of a.g) if (b.g.includes(g)) s++;
  return (0.15 * s) / Math.max(a.g.length, b.g.length);
}

function why(colike: number, cos: number, feature: number): { why: LinkWhy; ref?: number } {
  if (feature >= 0 && feature % 4 === F_COLL) return { why: 'franchise' };
  if (colike >= cos || feature < 0) return { why: colike > 0 ? 'fans' : 'genre' };
  const kind = feature % 4;
  if (kind === F_PP) return { why: 'people', ref: Math.floor(feature / 4) };
  if (kind === F_KW) return { why: 'keyword', ref: Math.floor(feature / 4) };
  return { why: colike > 0 ? 'fans' : 'genre' };
}

function langCode(l: string): number {
  let h = 0;
  for (let i = 0; i < l.length; i++) h = h * 31 + l.charCodeAt(i);
  return h & 0xffff;
}

/** the undirected, weighted graph of the links (a link either way counts; both ways adds up) */
export function linkGraph(links: readonly GLink[][]): Map<number, number>[] {
  const g: Map<number, number>[] = links.map(() => new Map());
  links.forEach((ls, i) => {
    for (const l of ls) {
      g[i]!.set(l.to, (g[i]!.get(l.to) ?? 0) + l.w);
      g[l.to]!.set(i, (g[l.to]!.get(i) ?? 0) + l.w);
    }
  });
  return g;
}

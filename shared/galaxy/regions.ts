// Taste regions: groups of titles that link mostly among themselves, found with Louvain modularity on the link graph,
// named after what their titles share most (rarely elsewhere), and coloured so that neighbouring regions get neighbouring
// hues (the galaxy reads as one blended gradient, not a patchwork). Pure and deterministic (tests/unit/galaxy-regions.test.ts).
import { isMoodTag } from '../catalog/mood';
import type { GTitle } from './types';

/**
 * Louvain: move each node to the neighbouring community that gains the most modularity, repeat until nothing moves, then
 * fold each community into one node and start again. Deterministic (nodes visited in index order). Returns a community id
 * per node, ids 0..n-1 ordered by size (largest first).
 */
export function louvain(graph: readonly Map<number, number>[], resolution = 1, maxLevels = 6): Int32Array {
  const n = graph.length;
  let comm: Int32Array = Int32Array.from({ length: n }, (_, i) => i);
  // current level's graph (adjacency as arrays) and the original node → current node map
  let adj: { to: Int32Array; w: Float64Array }[] = graph.map((m) => ({ to: Int32Array.from(m.keys()), w: Float64Array.from(m.values()) }));
  let member = Int32Array.from({ length: n }, (_, i) => i);
  for (let level = 0; level < maxLevels; level++) {
    const m = adj.length;
    const k = new Float64Array(m);
    let total = 0;
    for (let i = 0; i < m; i++) for (let e = 0; e < adj[i]!.w.length; e++) (k[i] += adj[i]!.w[e]!), (total += adj[i]!.w[e]!);
    if (total === 0) break;
    const c = Int32Array.from({ length: m }, (_, i) => i);
    const tot = Float64Array.from(k);
    const nbw = new Float64Array(m);
    const seen: number[] = [];
    let moved = true;
    let anyMove = false;
    for (let pass = 0; moved && pass < 20; pass++) {
      moved = false;
      for (let i = 0; i < m; i++) {
        const ci = c[i]!;
        const a = adj[i]!;
        for (let e = 0; e < a.to.length; e++) {
          const cj = c[a.to[e]!]!;
          if (a.to[e] === i) continue;
          if (nbw[cj] === 0) seen.push(cj);
          nbw[cj] += a.w[e]!;
        }
        tot[ci] -= k[i]!;
        let bestC = ci;
        let bestGain = (nbw[ci] ?? 0) - (resolution * tot[ci]! * k[i]!) / total;
        for (const cj of seen) {
          const gain = nbw[cj]! - (resolution * tot[cj]! * k[i]!) / total;
          if (gain > bestGain + 1e-12 || (Math.abs(gain - bestGain) <= 1e-12 && cj < bestC && gain > 0)) {
            bestGain = gain;
            bestC = cj;
          }
        }
        tot[bestC] += k[i]!;
        if (bestC !== ci) {
          c[i] = bestC;
          moved = true;
          anyMove = true;
        }
        for (const cj of seen) nbw[cj] = 0;
        nbw[ci] = 0;
        seen.length = 0;
      }
    }
    if (!anyMove) break;
    // renumber and fold
    const ren = new Map<number, number>();
    for (let i = 0; i < m; i++) if (!ren.has(c[i]!)) ren.set(c[i]!, ren.size);
    const next: Map<number, number>[] = Array.from({ length: ren.size }, () => new Map());
    for (let i = 0; i < m; i++) {
      const ci = ren.get(c[i]!)!;
      const a = adj[i]!;
      for (let e = 0; e < a.to.length; e++) {
        const cj = ren.get(c[a.to[e]!]!)!;
        next[ci]!.set(cj, (next[ci]!.get(cj) ?? 0) + a.w[e]!);
      }
    }
    member = member.map((x) => ren.get(c[x]!)!);
    adj = next.map((mm) => ({ to: Int32Array.from(mm.keys()), w: Float64Array.from(mm.values()) }));
    comm = member;
  }
  return bySize(comm);
}

function bySize(comm: Int32Array): Int32Array {
  const size = new Map<number, number>();
  for (const c of comm) size.set(c, (size.get(c) ?? 0) + 1);
  const order = [...size.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([c]) => c);
  const ren = new Map(order.map((c, i) => [c, i]));
  return comm.map((c) => ren.get(c)!);
}

/**
 * At most `max` regions, none smaller than `minSize` titles: a small community joins the region it links to most
 * (titles with no links at all join the region most of their genres point to, or the largest).
 */
export function mergeSmall(comm: Int32Array, graph: readonly Map<number, number>[], max: number, minSize: number): Int32Array {
  const out = Int32Array.from(comm);
  for (let round = 0; round < 8; round++) {
    const size = new Map<number, number>();
    for (const c of out) size.set(c, (size.get(c) ?? 0) + 1);
    const ranked = [...size.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const keep = new Set(ranked.filter(([, s], i) => i < max && s >= minSize).map(([c]) => c));
    if (!keep.size) keep.add(ranked[0]![0]);
    if (keep.size === size.size) break;
    // links from each small community to kept ones
    const pull = new Map<number, Map<number, number>>();
    graph.forEach((m, i) => {
      const ci = out[i]!;
      if (keep.has(ci)) return;
      let p = pull.get(ci);
      if (!p) pull.set(ci, (p = new Map()));
      for (const [j, w] of m) {
        const cj = out[j]!;
        if (keep.has(cj)) p.set(cj, (p.get(cj) ?? 0) + w);
      }
    });
    const largest = ranked[0]![0];
    const target = new Map<number, number>();
    for (const [c] of ranked) {
      if (keep.has(c)) continue;
      const p = pull.get(c);
      let best = -1, bw = 0;
      for (const [cj, w] of p ?? []) if (w > bw || (w === bw && cj < best)) (best = cj), (bw = w);
      target.set(c, best >= 0 ? best : round === 7 ? largest : c);
    }
    for (let i = 0; i < out.length; i++) {
      const t = target.get(out[i]!);
      if (t !== undefined) out[i] = t;
    }
  }
  return bySize(out);
}

export const GENRE_NAMES: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy',
  36: 'History', 27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Science fiction', 10770: 'TV movie', 53: 'Thriller',
  10752: 'War', 37: 'Western', 10759: 'Action & adventure', 10762: 'Kids', 10763: 'News', 10764: 'Reality', 10765: 'Sci-fi & fantasy',
  10766: 'Soap', 10767: 'Talk', 10768: 'War & politics',
};

const LANG_NAMES: Record<string, string> = {
  ja: 'Japanese', ko: 'Korean', zh: 'Chinese', cn: 'Cantonese', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', fr: 'French', es: 'Spanish',
  de: 'German', it: 'Italian', pt: 'Portuguese', ru: 'Russian', tr: 'Turkish', th: 'Thai', sv: 'Swedish', da: 'Danish', no: 'Norwegian', pl: 'Polish',
  nl: 'Dutch', fa: 'Persian', ar: 'Arabic', tl: 'Filipino', id: 'Indonesian',
};

/**
 * A name per region: its most telling keyword (share inside the region / share overall, and carried by at least 6 % of the
 * region), plus the original language when most of the region shares a non-English one ("Korean · Revenge"), or its
 * leading genre when no keyword stands out. Two regions never get the same name (the second gets its runner-up).
 */
export function nameRegions(titles: readonly GTitle[], region: Int32Array, kwName: (id: number) => string | undefined): string[] {
  const nReg = region.reduce((m, c) => Math.max(m, c + 1), 0);
  const size = new Array<number>(nReg).fill(0);
  const kwAll = new Map<number, number>();
  const gAll = new Map<number, number>();
  const kwIn: Map<number, number>[] = Array.from({ length: nReg }, () => new Map());
  const gIn: Map<number, number>[] = Array.from({ length: nReg }, () => new Map());
  const langIn: Map<string, number>[] = Array.from({ length: nReg }, () => new Map());
  titles.forEach((t, i) => {
    const r = region[i]!;
    size[r]++;
    for (const k of t.kw) (kwAll.set(k, (kwAll.get(k) ?? 0) + 1), kwIn[r]!.set(k, (kwIn[r]!.get(k) ?? 0) + 1));
    for (const g of t.g) (gAll.set(g, (gAll.get(g) ?? 0) + 1), gIn[r]!.set(g, (gIn[r]!.get(g) ?? 0) + 1));
    if (t.l) langIn[r]!.set(t.l, (langIn[r]!.get(t.l) ?? 0) + 1);
  });
  const n = titles.length || 1;
  const used = new Set<string>();
  const names: string[] = [];
  for (let r = 0; r < nReg; r++) {
    const s = size[r] || 1;
    const opts: { name: string; score: number }[] = [];
    for (const [k, c] of kwIn[r]!) {
      const name = kwName(k);
      if (!name || isMoodTag(name) || META_KEYWORDS.test(name) || c < Math.max(2, s * 0.08)) continue;
      const lift = c / s / ((kwAll.get(k) ?? 1) / n);
      // a keyword names a region only when it is clearly more common there than anywhere else
      if (lift < 2.5) continue;
      opts.push({ name: cap(name), score: Math.log(lift) * Math.sqrt(c / s) });
    }
    for (const [g, c] of gIn[r]!) {
      const name = GENRE_NAMES[g];
      if (!name || c < s * 0.3) continue;
      const lift = c / s / ((gAll.get(g) ?? 1) / n);
      opts.push({ name, score: Math.log(Math.max(lift, 1.0001)) * Math.sqrt(c / s) * 0.8 });
    }
    // two leading genres together ("Crime & Thriller") when one alone is taken or says too little
    const lead = [...gIn[r]!.entries()].filter(([g, c]) => GENRE_NAMES[g] && c >= s * 0.3).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 3);
    for (let a = 0; a < lead.length; a++)
      for (let b = a + 1; b < lead.length; b++) {
        const [ga, ca] = lead[a]!, [gb, cb] = lead[b]!;
        const la = ca / s / ((gAll.get(ga) ?? 1) / n), lb = cb / s / ((gAll.get(gb) ?? 1) / n);
        opts.push({ name: [GENRE_NAMES[ga]!, GENRE_NAMES[gb]!].sort().join(' & '), score: 0.6 * Math.log(Math.max(la * lb, 1.0001)) * Math.sqrt(Math.min(ca, cb) / s) });
      }
    // last resort: the region's most common telling keyword, even if it isn't rare elsewhere
    const common = [...kwIn[r]!.entries()].map(([k, c]) => ({ name: kwName(k), c })).filter((x) => x.name && !isMoodTag(x.name) && !META_KEYWORDS.test(x.name)).sort((a, b) => b.c - a.c || a.name!.localeCompare(b.name!));
    for (const x of common.slice(0, 5)) opts.push({ name: cap(x.name!), score: -10 + x.c / s });
    opts.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    const [lang, lc] = [...langIn[r]!.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['en', 0];
    const prefix = lang !== 'en' && lc >= s * 0.6 && LANG_NAMES[lang] ? LANG_NAMES[lang] : '';
    let name = '';
    for (const o of opts) {
      const cand = prefix && o.name !== prefix ? `${prefix} · ${o.name}` : o.name;
      if (!used.has(cand)) {
        name = cand;
        break;
      }
    }
    if (!name) name = prefix || `Region ${r + 1}`;
    used.add(name);
    names.push(name);
  }
  return names;
}

/** TMDB keywords about the making, not the story: never a region's name */
const META_KEYWORDS = /^(duringcreditsstinger|aftercreditsstinger|woman director|independent film|based on (a )?(novel|book|comic|true story|play|short story|video game|manga|tv series|young adult novel)( or book)?|sequel|prequel|remake|3d|live action remake|anime|aftercreditsstinger|duringcreditsstinger|short film|black and white|silent film|lgbt)$/i;

/** "world war ii" → "World War II", "london england" → "London England" */
const cap = (s: string) => s.split(' ').map((w) => (/^(i{1,3}|iv|vi{0,3}|ix|x)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

/**
 * Hues so that regions next to each other in space get hues next to each other: regions are ordered by their angle around
 * the galaxy's centre (seen from above), and the colour wheel is laid along that order.
 */
export function regionHues(centroids: readonly { x: number; z: number; size: number }[]): number[] {
  if (!centroids.length) return [];
  const order = centroids.map((c, i) => ({ i, a: Math.atan2(c.z, c.x) })).sort((a, b) => a.a - b.a || a.i - b.i);
  const hues = new Array<number>(centroids.length).fill(0);
  order.forEach((o, rank) => (hues[o.i] = Math.round((rank / order.length) * 360) % 360));
  return hues;
}

/** a title's own colour: its region's hue, pulled towards the hues of the regions its links reach (borders blend) */
export function blendedHue(own: number, linked: readonly { hue: number; w: number }[]): number {
  let x = 2 * Math.cos((own * Math.PI) / 180), y = 2 * Math.sin((own * Math.PI) / 180);
  for (const l of linked) {
    x += l.w * Math.cos((l.hue * Math.PI) / 180);
    y += l.w * Math.sin((l.hue * Math.PI) / 180);
  }
  if (Math.hypot(x, y) < 1e-6) return own;
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

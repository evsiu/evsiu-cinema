// Instant typeahead: an in-memory prefix index over library titles, people and recent/popular TMDB results.
// Synchronous and allocation-light so suggestions update within one frame of a keypress (<50 ms budget).
import { allowedTypos, editDistance, normalize, tokens } from './fuzzy';

export interface IndexEntry {
  id: string;
  label: string;
  kind: 'movie' | 'show' | 'person' | 'genre';
  sub?: string;
  /** popularity / ready boost */
  weight?: number;
  ready?: boolean;
}

export class LocalIndex {
  private byPrefix = new Map<string, number[]>();
  private entries: IndexEntry[] = [];
  private normLabels: string[] = [];
  private ids = new Set<string>();

  constructor(entries: IndexEntry[] = []) {
    this.add(entries);
  }

  get size(): number {
    return this.entries.length;
  }

  add(entries: IndexEntry[]): void {
    for (const e of entries) {
      if (this.ids.has(e.id)) continue; // O(1): adding a 5,000-title library stays linear
      this.ids.add(e.id);
      const idx = this.entries.push(e) - 1;
      this.normLabels.push(normalize(e.label));
      for (const tok of tokens(e.label)) {
        for (let n = 1; n <= Math.min(tok.length, 12); n++) {
          const p = tok.slice(0, n);
          const list = this.byPrefix.get(p);
          if (list) list.push(idx);
          else this.byPrefix.set(p, [idx]);
        }
      }
    }
  }

  query(q: string, limit = 8): IndexEntry[] {
    const qt = tokens(q);
    if (!qt.length) return [];
    const nq = normalize(q);
    // every query token must prefix-match some token of the label (last token may be partial)
    let cand: Set<number> | null = null;
    for (const t of qt) {
      let hits = this.byPrefix.get(t.slice(0, 12)) ?? [];
      if (!hits.length && t.length >= 5) {
        // one typo on longer words: scan prefixes of the same first letter
        const alt: number[] = [];
        for (const [p, ids] of this.byPrefix) if (p.length === Math.min(t.length, 12) && p[0] === t[0] && editDistance(p, t.slice(0, 12), allowedTypos(t.length)) <= 1) alt.push(...ids);
        hits = alt;
      }
      const s = new Set(hits);
      const prev: Set<number> | null = cand;
      const next: Set<number> = prev === null ? s : new Set([...prev].filter((x) => s.has(x)));
      cand = next;
      if (!next.size) return [];
    }
    return [...(cand ?? [])]
      .map((i) => ({ i, score: (this.normLabels[i].startsWith(nq) ? 2 : this.normLabels[i].includes(nq) ? 1 : 0) + (this.entries[i].ready ? 0.3 : 0) + Math.min(1, (this.entries[i].weight ?? 0) / 1000) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => this.entries[x.i]);
  }
}

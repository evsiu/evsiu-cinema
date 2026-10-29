// Search also finds the PLACES in the app, not only titles: "ghibli" → the Studio Ghibli page, "netflix" → Netflix, "heist" → the
// Heists & Capers collection, "anime" → the Anime collections. Pure; unit-tested in tests/unit/search-places.test.ts.
import { BRANDS } from '../catalog/brands';
import { COLLECTIONS } from '../catalog/collections';
import { SERVICES } from '../catalog/services';
import type { SearchPlace } from '../types';
import { fuzzyScore, normalize } from './fuzzy';

const ENTRIES: { place: SearchPlace; names: string[]; kids: boolean }[] = [
  ...BRANDS.map((b) => ({ place: { kind: 'brand' as const, id: b.id, title: b.label, subtitle: b.tagline }, names: [b.label, b.id], kids: !!b.kids })),
  ...SERVICES.map((s) => ({ place: { kind: 'service' as const, id: s.id, title: s.label, subtitle: 'Popular on this service' }, names: [s.label, s.id], kids: true })),
  ...COLLECTIONS.map((c) => ({ place: { kind: 'collection' as const, id: c.id, title: c.title, subtitle: c.subtitle }, names: [c.title, c.id.replace(/-/g, ' ')], kids: !!c.kids })),
];

/** the places whose name matches the query (best first, a brand before a collection when they tie) */
export function placesMatching(q: string, o: { kids?: boolean; limit?: number } = {}): SearchPlace[] {
  const nq = normalize(q);
  if (nq.length < 3) return [];
  const rank = { brand: 0.03, service: 0.02, collection: 0 } as const;
  const out: { p: SearchPlace; s: number }[] = [];
  const seen = new Set<string>();
  for (const e of ENTRIES) {
    if (o.kids && !e.kids) continue;
    // a brand and a collection of the same name (Pixar, Ghibli, A24) are one place to the person: the brand page wins
    const key = normalize(e.place.title);
    const s = Math.max(...e.names.map((n) => fuzzyScore(q, n))) + rank[e.place.kind];
    if (s < 0.8) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ p: e.place, s });
  }
  return out.sort((a, b) => b.s - a.s).slice(0, o.limit ?? 8).map((x) => x.p);
}

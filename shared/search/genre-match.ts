// Genres whose name or a synonym fuzzily matches the query (score >= 0.8). Used by the search page and the ranked results.
import { GENRES } from '../genres';
import type { Genre } from '../types';
import { fuzzyScore } from './fuzzy';

export function genreMatches(q: string): Genre[] {
  const out: Genre[] = [];
  for (const g of GENRES) {
    const s = Math.max(fuzzyScore(q, g.name), ...g.synonyms.map((x) => fuzzyScore(q, x)));
    if (s >= 0.8) out.push({ id: g.id, name: g.name, seed: g.seed, tmdbMovieId: g.tmdbMovieId, tmdbTvId: g.tmdbTvId });
  }
  return out;
}

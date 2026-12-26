// How another version of a film is addressed: "<the film's id>-<version>". Small on purpose: every page loads it (the versions are in cuts.ts).
export const cutTitleId = (tmdbId: number, cut: string): string => `tmdb-movie-${tmdbId}-${cut}`;
/** the film's own id, whichever version the id names */
export const baseTitleId = (id: string): string => id.replace(/^(tmdb-movie-\d+)-[a-z]+$/, '$1');
/** what a tile's Play starts: a film being watched in another version carries on in that one */
export const playId = (t: { id: string; tmdbId?: number; cut?: string }): string => (t.cut && t.tmdbId ? cutTitleId(t.tmdbId, t.cut) : t.id);

// Is a film out for home viewing? Asked right before anything is searched or grabbed. Radarr's own availability check does not run for a
// search started through its API (it counts as "asked for by a person"), so every place that starts one asks here first.
import type { FilmVerdict, RadarrMovieDates } from '../../../shared/release-gate';
import { arrCall } from './arrhttp';
import type { ArrEndpoint } from './arrstatus';
import { sharedReleaseBook } from './release-book';

/** the verdict on one Radarr film; a file it already has does not count as a release. Throws when Radarr cannot be read */
export async function homeGateOf(fetchImpl: typeof fetch, e: ArrEndpoint, movieId: number, now = Date.now()): Promise<FilmVerdict> {
  const m = await arrCall<(RadarrMovieDates & { tmdbId?: number; title?: string }) | undefined>(fetchImpl, e, 'GET', `/api/v3/movie/${movieId}`, {}, undefined, 8000);
  const book = sharedReleaseBook();
  await book.refresh(m?.tmdbId);
  const v = book.film(m?.tmdbId, m ? { ...m, hasFile: false } : undefined, now);
  if (v.unreleased) book.refused(m?.tmdbId ? `movie:${m.tmdbId}` : `radarr:${movieId}`, 'search', v, m?.title);
  return v;
}

/** the films of a search that may be searched; one Radarr cannot answer for is left out (the search itself would fail too) */
export async function releasedMovieIds(fetchImpl: typeof fetch, e: ArrEndpoint, ids: number[], now = Date.now()): Promise<number[]> {
  const ok = await Promise.all(ids.map((id) => homeGateOf(fetchImpl, e, id, now).then((g) => !g.unreleased, () => false)));
  return ids.filter((_, i) => ok[i]);
}

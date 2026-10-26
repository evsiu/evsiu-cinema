// Maps parsed NL queries / browse filters to Seerr `/discover/movies` and `/discover/tv` query params.
// Every param name here is checked against contracts/seerr-api.yml in tests/contract/seerr-spec.test.ts.
import { genreById } from '../genres';
import type { BrowseFilters, TitleKind } from '../types';
import type { ParsedQuery } from './parse';

export type DiscoverParams = Record<string, string | number>;

/** TMDB lists announced films and shows with future dates and thousands of titles nobody rated; a streaming page wants neither. */
export const BROWSE_FLOOR = { movie: 60, tv: 25, newest: 8 } as const;

export function discoverParams(kind: TitleKind, f: BrowseFilters & { yearFrom?: number; yearTo?: number; year?: number; genres?: string[] }, today: string = new Date().toISOString().slice(0, 10)): DiscoverParams {
  const p: DiscoverParams = {};
  const genreIds = (f.genres ?? (f.genre ? [f.genre] : []))
    .map((g) => genreById(g))
    .map((g) => (kind === 'movie' ? g?.tmdbMovieId : g?.tmdbTvId))
    .filter((x): x is number => typeof x === 'number');
  if (genreIds.length) p.genre = [...new Set(genreIds)].join(','); // comma = AND in TMDB discover
  let from: number | undefined;
  let to: number | undefined;
  if (f.decade) {
    from = f.decade;
    to = f.decade + 9;
  }
  if (f.year) from = to = f.year;
  if (f.yearFrom) from = f.yearFrom;
  if (f.yearTo) to = f.yearTo - 1;
  const gte = kind === 'movie' ? 'primaryReleaseDateGte' : 'firstAirDateGte';
  const lte = kind === 'movie' ? 'primaryReleaseDateLte' : 'firstAirDateLte';
  if (from) p[gte] = `${from}-01-01`;
  // never past today: unreleased titles can't be played (a decade or year in the future is capped, not honoured)
  const upper = to ? `${to}-12-31` : today;
  p[lte] = upper < today ? upper : today;
  if (f.minRuntime) p.withRuntimeGte = f.minRuntime;
  if (f.maxRuntime) p.withRuntimeLte = f.maxRuntime;
  p.voteCountGte = f.sort === 'newest' ? BROWSE_FLOOR.newest : kind === 'movie' ? BROWSE_FLOOR.movie : BROWSE_FLOOR.tv;
  if (f.minScore) {
    p.voteAverageGte = f.minScore;
    p.voteCountGte = Math.max(Number(p.voteCountGte), 50);
  }
  if (f.language) p.language = f.language;
  const dateField = kind === 'movie' ? 'primary_release_date' : 'first_air_date';
  switch (f.sort) {
    case 'newest':
      p.sortBy = `${dateField}.desc`;
      break;
    case 'oldest':
      p.sortBy = `${dateField}.asc`;
      break;
    case 'score':
      p.sortBy = 'vote_average.desc';
      p.voteCountGte = Math.max(Number(p.voteCountGte ?? 0), 200);
      break;
    case 'az':
      p.sortBy = kind === 'movie' ? 'title.asc' : 'name.asc';
      break;
    default:
      p.sortBy = 'popularity.desc';
  }
  if (f.page && f.page > 1) p.page = f.page;
  return p;
}

export function discoverParamsFromQuery(kind: TitleKind, q: ParsedQuery): DiscoverParams {
  return discoverParams(kind, {
    genres: q.genres,
    decade: q.decade,
    year: q.year,
    yearFrom: q.yearFrom,
    yearTo: q.yearTo,
    maxRuntime: q.maxRuntime,
    minRuntime: q.minRuntime,
    sort: q.sort === 'newest' ? 'newest' : q.sort === 'score' ? 'score' : 'popular',
  });
}

// A person's full filmography straight from TMDB (combined_credits). Seerr serves the same list but drops
// `first_credit_air_date`, the date of the person's own first episode: without it a guest spot on a talk show that began in
// 1953 reads as a 1953 credit. Used when a TMDB read token is configured; the person page falls back to Seerr otherwise.
import { REGULAR_MIN_EPISODES, isNonFiction } from '../../../shared/people';
import type { SeerrCredit } from './seerr';

interface RawCredit {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  first_credit_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids?: number[];
  overview?: string;
  popularity?: number;
  vote_average?: number;
  character?: string;
  job?: string;
  department?: string;
  episode_count?: number;
  original_language?: string;
  adult?: boolean;
}

export function mapTmdbCredit(r: RawCredit): SeerrCredit | null {
  if (r.media_type !== 'movie' && r.media_type !== 'tv') return null;
  return {
    id: r.id, mediaType: r.media_type,
    ...(r.title ? { title: r.title } : {}), ...(r.name ? { name: r.name } : {}),
    ...(r.release_date ? { releaseDate: r.release_date } : {}), ...(r.first_air_date ? { firstAirDate: r.first_air_date } : {}),
    ...(r.first_credit_air_date ? { firstCreditAirDate: r.first_credit_air_date } : {}),
    posterPath: r.poster_path ?? null, backdropPath: r.backdrop_path ?? null, genreIds: r.genre_ids ?? [],
    overview: r.overview ?? '', popularity: r.popularity, voteAverage: r.vote_average,
    ...(r.character !== undefined ? { character: r.character } : {}), ...(r.job !== undefined ? { job: r.job } : {}),
    ...(r.department ? { department: r.department } : {}), ...(r.episode_count ? { episodeCount: r.episode_count } : {}),
    ...(r.original_language ? { originalLanguage: r.original_language } : {}),
  } as SeerrCredit;
}

export async function tmdbCombinedCredits(base: string, token: string, personId: number, fetchImpl: typeof fetch = fetch): Promise<{ cast: SeerrCredit[]; crew: SeerrCredit[] }> {
  const r = await fetchImpl(`${base}/person/${personId}/combined_credits`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`TMDB combined_credits ${r.status}`);
  const j = (await r.json()) as { cast?: RawCredit[]; crew?: RawCredit[] };
  // adult titles never reach the app (Seerr leaves them out too)
  const map = (xs: RawCredit[] | undefined) => (xs ?? []).filter((x) => !x.adult).map(mapTmdbCredit).filter((x): x is SeerrCredit => !!x);
  return { cast: map(j.cast), crew: map(j.crew) };
}

const PREMIERE_DAYS = 60;
/** a part of a few episodes that began with the show itself: maybe the lead of a short series, not a guest. The show's length decides (people.ts) */
export function maybeShortSeriesLead(c: SeerrCredit): boolean {
  if (c.mediaType !== 'tv' || !c.episodeCount || c.episodeCount >= REGULAR_MIN_EPISODES || isNonFiction(undefined, c.genreIds)) return false;
  const gap = Date.parse(c.firstCreditAirDate ?? '') - Date.parse(c.firstAirDate ?? '');
  return gap >= 0 && gap <= PREMIERE_DAYS * 86_400_000;
}

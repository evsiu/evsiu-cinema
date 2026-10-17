// TMDB v3 response fixtures, typed with tmdb-ts's TMDB types so `tsc` checks every fixture against the same shapes
// the browser client is written against. Titles are placeholders (except where a test needs a real chart title to
// match); ids are made up.
import type { Movie, MovieDetails, Search, TV, TvShowDetails, WatchProviderResult, PersonDetails, SeasonDetails, Credits, Images, Videos, ReleaseDates, PersonCombinedCredits } from 'tmdb-ts';

const allPriorities = {} as WatchProviderResult['results'][number]['display_priorities'];

export const watchProvidersMovie: WatchProviderResult = {
  results: [
    { provider_id: 3008, provider_name: 'Netflix', logo_path: '/n.png', display_priority: 1, display_priorities: allPriorities },
    { provider_id: 3015, provider_name: 'Hulu', logo_path: '/h.png', display_priority: 2, display_priorities: allPriorities },
    { provider_id: 3350, provider_name: 'Apple TV Plus', logo_path: '/a.png', display_priority: 3, display_priorities: allPriorities },
    { provider_id: 2, provider_name: 'Apple TV', logo_path: '/s.png', display_priority: 9, display_priorities: allPriorities },
  ],
};
export const watchProvidersTv: WatchProviderResult = { results: watchProvidersMovie.results.slice(0, 3) };

export function movie(id: number, title: string, extra: Partial<Movie> = {}): Movie {
  return { id, title, original_title: title, poster_path: `/p${id}.jpg`, backdrop_path: `/b${id}.jpg`, adult: false, overview: 'Placeholder.', release_date: '2025-05-01', genre_ids: [28], original_language: 'en', popularity: 100, vote_count: 900, video: false, vote_average: 7.2, ...extra };
}
export function tv(id: number, name: string, extra: Partial<TV> = {}): TV {
  return { id, name, original_name: name, poster_path: `/p${id}.jpg`, backdrop_path: `/b${id}.jpg`, adult: false, overview: 'Placeholder.', first_air_date: '2024-02-01', genre_ids: [18], origin_country: ['US'], original_language: 'en', popularity: 80, vote_count: 400, vote_average: 7.9, ...extra };
}
export const page = <T>(results: T[]): Search<T> => ({ page: 1, results, total_pages: 1, total_results: results.length });

const credits: Credits = {
  id: 5001,
  cast: [{ adult: false, gender: 1, id: 71, known_for_department: 'Acting', name: 'Placeholder Actor', original_name: 'Placeholder Actor', popularity: 10, profile_path: '/pa.jpg', cast_id: 1, character: 'Lead', credit_id: 'c1', order: 0 }],
  crew: [{ adult: false, gender: 2, id: 72, known_for_department: 'Directing', name: 'Placeholder Director', original_name: 'Placeholder Director', popularity: 5, profile_path: '', credit_id: 'c2', department: 'Directing', job: 'Director' }],
};
const images: Images = {
  id: 5001,
  backdrops: [],
  posters: [],
  logos: [
    { aspect_ratio: 3, file_path: '/logo-fr.png', height: 100, iso_639_1: 'fr', vote_average: 9, vote_count: 3, width: 300 },
    { aspect_ratio: 3, file_path: '/logo-en.png', height: 100, iso_639_1: 'en', vote_average: 5, vote_count: 2, width: 300 },
  ],
};
const videos: Videos = { id: 5001, results: [{ id: 'v1', iso_639_1: 'en', iso_3166_1: 'US', key: 'abc', name: 'Official Trailer', site: 'YouTube', size: 1080, type: 'Trailer' }] };
const releaseDates: ReleaseDates = {
  id: 5001,
  results: [
    { iso_3166_1: 'GB', release_dates: [{ certification: '12A', descriptors: [], iso_639_1: '', note: '', release_date: '2025-05-01', type: 3 }] },
    { iso_3166_1: 'US', release_dates: [{ certification: '', descriptors: [], iso_639_1: '', note: '', release_date: '2025-05-01', type: 1 }, { certification: 'PG-13', descriptors: [], iso_639_1: '', note: '', release_date: '2025-05-02', type: 3 }] },
  ],
};
export const movieDetails: MovieDetails & { credits: Credits; images: Images; videos: Videos; release_dates: ReleaseDates; recommendations: Search<Movie> } = {
  adult: false, backdrop_path: '/b5001.jpg', belongs_to_collection: { id: 9, name: 'Placeholder Collection', poster_path: '', backdrop_path: '' }, budget: 0,
  genres: [{ id: 28, name: 'Action' }, { id: 878, name: 'Science Fiction' }], homepage: '', id: 5001, imdb_id: null, original_language: 'en', original_title: 'Placeholder Feature',
  overview: 'A placeholder overview.', popularity: 200, poster_path: '/p5001.jpg', production_companies: [{ id: 1, logo_path: '', name: 'Placeholder Studio', origin_country: 'US' }],
  production_countries: [], release_date: '2025-05-01', revenue: 0, runtime: 128, spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }], status: 'Released',
  tagline: 'A tagline.', title: 'Placeholder Feature', video: false, vote_average: 7.4, vote_count: 2000,
  credits, images, videos, release_dates: releaseDates, recommendations: page([movie(5002, 'Placeholder Sequel')]),
};
export const tvDetails: TvShowDetails & { credits: Credits; images: Images; videos: Videos; content_ratings: { results: { iso_3166_1: string; rating: string }[] } } = {
  backdrop_path: '/b6001.jpg', created_by: [], episode_run_time: [52], first_air_date: '2024-02-01', genres: [{ id: 18, name: 'Drama' }], homepage: '', id: 6001, in_production: true,
  languages: ['en'], last_air_date: '2025-01-01', last_episode_to_air: {} as TvShowDetails['last_episode_to_air'], name: 'Placeholder Series', networks: [{ id: 1, logo_path: '', name: 'Placeholder Network', origin_country: 'US' }],
  number_of_episodes: 2, number_of_seasons: 1, origin_country: ['US'], original_language: 'en', original_name: 'Placeholder Series', overview: 'Placeholder.', popularity: 90, poster_path: '/p6001.jpg',
  production_companies: [], production_countries: [], seasons: [{ air_date: '2024-02-01', episode_count: 2, id: 1, name: 'Specials', overview: '', poster_path: '', season_number: 0 }, { air_date: '2024-02-01', episode_count: 2, id: 2, name: 'Season 1', overview: '', poster_path: '', season_number: 1 }],
  spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }], status: 'Returning Series', tagline: '', type: 'Scripted', vote_average: 8.1, vote_count: 700,
  credits, images, videos, content_ratings: { results: [{ iso_3166_1: 'US', rating: 'TV-14' }] },
};
export const season1: SeasonDetails = {
  air_date: '2024-02-01', name: 'Season 1', overview: '', id: 2, poster_path: null, season_number: 1,
  episodes: [1, 2].map((n) => ({ air_date: '2024-02-0' + n, episode_number: n, crew: [], guest_stars: [], id: 600 + n, name: `Episode ${n}`, overview: '', production_code: '', season_number: 1, still_path: `/s${n}.jpg`, vote_average: 7, vote_count: 3, show_id: 6001, runtime: 50 })) as unknown as SeasonDetails['episodes'],
};
export const personDetails: PersonDetails & { combined_credits: PersonCombinedCredits } = {
  birthday: '1980-01-01', known_for_department: 'Acting', deathday: '', id: 71, name: 'Placeholder Actor', also_known_as: [], gender: 1, biography: 'Placeholder biography.', popularity: 10,
  place_of_birth: '', profile_path: '/pa.jpg', adult: false, imdb_id: '', homepage: '',
  combined_credits: { id: 71, cast: [{ ...movie(5001, 'Placeholder Feature'), media_type: 'movie', character: 'Lead', credit_id: 'x', order: 0 } as unknown as PersonCombinedCredits['cast'][number]], crew: [] },
};

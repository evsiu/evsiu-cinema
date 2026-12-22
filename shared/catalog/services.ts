// The streaming services evsiu Media merges, and the categories it builds rows for.
// Provider ids are NEVER hardcoded: they are resolved by name from Seerr's (or TMDB's) watch-provider list at startup,
// because TMDB ids change when services rebrand (HBO Max → Max → HBO Max, "Apple TV Plus" → "Apple TV").
// Labels are plain text; the UI draws neutral monogram tiles — no brand logos or brand colours.
// Current names (verified Oct 2026): "Max" became "HBO Max" again on July 9, 2025
// (https://www.hollywoodreporter.com/tv/tv-news/why-hbo-is-rebranding-everything-max-cinemax-1236361365,
// https://www.mactrast.com/2025/07/the-hbo-max-name-makes-a-return-after-two-years/); "Apple TV+" became "Apple TV" in
// October 2025 (https://www.gsmarena.com/apple_tv_rebranded_to_apple_tv-news-69901.php). The ids ('max', 'appletv')
// stay as they were so saved links and settings keep working.

export type ServiceId = 'netflix' | 'max' | 'disney' | 'prime' | 'appletv' | 'hulu' | 'paramount' | 'peacock';

export interface ServiceDef {
  id: ServiceId;
  label: string;
  /** short uppercase text for the poster-corner chip */
  chip: string;
  /** monogram for the sidebar tile */
  mono: string;
  /**
   * Accepted TMDB provider names, in preference groups: the first group with any match wins and every match in it is
   * used (e.g. Paramount Plus + Paramount+ with Showtime). Later groups are fallbacks only.
   */
  names: string[][];
}

export const SERVICES: ServiceDef[] = [
  { id: 'netflix', label: 'Netflix', chip: 'NETFLIX', mono: 'N', names: [['Netflix', 'Netflix Standard with Ads', 'Netflix basic with Ads']] },
  { id: 'max', label: 'HBO Max', chip: 'HBO MAX', mono: 'M', names: [['HBO Max', 'Max'], ['HBO Max Amazon Channel', 'Max Amazon Channel'], ['HBO Now', 'HBO Go']] },
  { id: 'disney', label: 'Disney+', chip: 'DISNEY+', mono: 'D', names: [['Disney Plus', 'Disney+']] },
  { id: 'prime', label: 'Prime Video', chip: 'PRIME', mono: 'P', names: [['Amazon Prime Video', 'Amazon Prime Video with Ads', 'Prime Video']] },
  // the channel inside Prime Video lags behind the service: 11 titles were on it alone, long gone from HBO Max (Prometheus, 22 Dec 2026)
  // "Apple TV" alone is also the name of the store (rent/buy) on some TMDB snapshots, so it is a fallback only
  { id: 'appletv', label: 'Apple TV', chip: 'APPLE TV', mono: 'A', names: [['Apple TV Plus', 'Apple TV+'], ['Apple TV']] },
  { id: 'hulu', label: 'Hulu', chip: 'HULU', mono: 'H', names: [['Hulu']] },
  { id: 'paramount', label: 'Paramount+', chip: 'PARAMOUNT+', mono: 'P+', names: [['Paramount Plus', 'Paramount+', 'Paramount+ with Showtime', 'Paramount Plus Premium', 'Paramount Plus Essential']] },
  { id: 'peacock', label: 'Peacock', chip: 'PEACOCK', mono: 'Pk', names: [['Peacock Premium', 'Peacock Premium Plus', 'Peacock']] },
];

export const serviceById = (id: string): ServiceDef | undefined => SERVICES.find((s) => s.id === id);

export interface ProviderEntry {
  id: number;
  name: string;
}

export const normName = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\+/g, ' plus')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Resolve each service to its TMDB provider ids by name (movie and TV lists merged). Unresolved services are omitted. */
export function resolveProviders(lists: ProviderEntry[][]): Partial<Record<ServiceId, number[]>> {
  const all = new Map<string, Set<number>>();
  for (const l of lists) for (const p of l) {
    if (!p || typeof p.id !== 'number' || typeof p.name !== 'string') continue;
    const k = normName(p.name);
    if (!all.has(k)) all.set(k, new Set());
    all.get(k)!.add(p.id);
  }
  const out: Partial<Record<ServiceId, number[]>> = {};
  for (const s of SERVICES) {
    for (const group of s.names) {
      const ids = new Set<number>();
      for (const n of group) for (const id of all.get(normName(n)) ?? []) ids.add(id);
      if (ids.size) {
        out[s.id] = [...ids].sort((a, b) => a - b);
        break;
      }
    }
  }
  return out;
}

// ---------- categories ----------

export interface CategoryDef {
  id: string;
  title: string;
  /** TMDB genre ids (pipe = OR, as TMDB's with_genres); undefined = not offered for that media type */
  movieGenres?: string;
  tvGenres?: string;
  /** TMDB keyword ids (anime = 210024) */
  keywords?: string;
  /** keep only titles whose original language is not English */
  international?: boolean;
  /** original languages to ask for (ISO 639-1, pipe = OR) */
  languages?: string;
  /** the evsiu genre ids a title must carry to count (used to filter trending / official lists into the row) */
  genreIds?: number[];
  /** where the row's "See all" goes when the category is not one of the app's genres (no /genre page): the same titles, every one of them */
  seeAll?: string;
}

/** the screen languages of the International row. Not Japanese: anime (which has a row of its own) fills that list; live-action Japanese titles come from the services' popular lists */
const WORLD_LANGUAGES = 'ko|es|fr|de|it|pt|hi|ta|te|ml|bn|zh|cn|th|id|tl|vi|tr|ar|he|fa|ru|uk|pl|cs|hu|ro|el|da|sv|no|fi|is|nl';

export const CATEGORIES: CategoryDef[] = [
  { id: 'action', title: 'Action & Adventure', movieGenres: '28|12', tvGenres: '10759', genreIds: [28, 12, 10759] },
  { id: 'comedy', title: 'Comedy', movieGenres: '35', tvGenres: '35', genreIds: [35] },
  { id: 'drama', title: 'Drama', movieGenres: '18', tvGenres: '18', genreIds: [18] },
  { id: 'scifi', title: 'Sci-Fi & Fantasy', movieGenres: '878|14', tvGenres: '10765', genreIds: [878, 14, 10765] },
  { id: 'thriller', title: 'Thriller', movieGenres: '53', tvGenres: '9648', genreIds: [53, 9648] },
  { id: 'crime', title: 'Crime', movieGenres: '80', tvGenres: '80', genreIds: [80] },
  { id: 'horror', title: 'Horror', movieGenres: '27', genreIds: [27] },
  { id: 'romance', title: 'Romance', movieGenres: '10749', genreIds: [10749] },
  { id: 'animation', title: 'Animation', movieGenres: '16', tvGenres: '16', genreIds: [16] },
  { id: 'family', title: 'Family & Kids', movieGenres: '10751', tvGenres: '10751|10762', genreIds: [10751, 10762] },
  { id: 'documentary', title: 'Documentary', movieGenres: '99', tvGenres: '99', genreIds: [99] },
  { id: 'anime', title: 'Anime', movieGenres: '16', tvGenres: '16', keywords: '210024', genreIds: [16], seeAll: '/collections/anime' },
  { id: 'international', title: 'International', international: true, languages: WORLD_LANGUAGES, seeAll: '/theme/foreign-language' },
  { id: 'reality', title: 'Reality', tvGenres: '10764', genreIds: [10764], seeAll: '/theme/reality' },
];

/** Vote-count quality floors (TMDB vote_count): below these a title is penalised, and discover queries ask for them. */
export const FLOORS = { movie: 300, tv: 150, newMovie: 25, newTv: 10 } as const;

/** Source weights for reciprocal-rank fusion. */
export const WEIGHTS = { official: 1.5, service: 1.0, trending: 0.8, category: 1.0 } as const;

export const ATTRIBUTION = {
  justwatch: 'Streaming availability data by JustWatch',
  tmdb: 'This product uses the TMDB API but is not endorsed or certified by TMDB',
  netflix: 'Netflix Top 10 from Netflix’s official weekly lists (Tudum)',
} as const;

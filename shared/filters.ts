// Library filtering shared by browse, search and the kids profile.
import { genreById } from './genres';
import type { BrowseFilters, Profile, TitleSummary } from './types';

const MOVIE_CERTS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];
/** TV ratings mapped onto the movie scale (TV-Y..TV-MA → G..R) */
const TV_TO_LEVEL: Record<string, number> = { 'TV-Y': 0, 'TV-Y7': 0, 'TV-G': 0, 'TV-PG': 1, 'TV-14': 2, 'TV-MA': 3 };

export function certLevel(cert?: string): number {
  if (!cert) return 2; // unknown = treat as PG-13: hidden from strict kids profiles
  const c = cert.toUpperCase().replace(/^US-/, '');
  const m = MOVIE_CERTS.indexOf(c);
  if (m >= 0) return m;
  if (c in TV_TO_LEVEL) return TV_TO_LEVEL[c];
  if (c === 'NR' || c === 'UNRATED') return 3;
  return 2;
}

/**
 * A limited (kids) profile sees a title only when its US certification is KNOWN and within the ceiling. An unknown
 * certification is never "probably fine": adult animation and anime often reach discovery lists without one.
 */
export function allowedForProfile(t: Pick<TitleSummary, 'cert'>, profile: Pick<Profile, 'maxCert'> | null | undefined): boolean {
  if (!profile?.maxCert) return true;
  if (!t.cert || !t.cert.trim()) return false;
  return certLevel(t.cert) <= certLevel(profile.maxCert);
}

export function isOnNas(t: TitleSummary): boolean {
  return t.availability.state === 'ready' || t.availability.state === 'partial';
}

export function applyFilters(items: TitleSummary[], f: BrowseFilters): TitleSummary[] {
  const g = f.genre ? genreById(f.genre) : undefined;
  let out = items.filter((t) => {
    if (f.kind && f.kind !== 'all' && t.kind !== f.kind) return false;
    if (g && !t.genres.some((x) => x.toLowerCase() === g.name.toLowerCase())) return false;
    if (f.decade && (t.year < f.decade || t.year > f.decade + 9)) return false;
    if (f.minScore && (t.score ?? 0) < f.minScore) return false;
    if (f.maxRuntime && (t.runtimeMin ?? 999) > f.maxRuntime) return false; // shows: episode runtime
    if (f.minRuntime && (t.runtimeMin ?? 0) < f.minRuntime) return false;
    if (f.is4k && !(t.badges ?? []).includes('4K')) return false;
    if (f.language && f.language !== 'any' && t.language && t.language !== f.language) return false;
    if (f.where === 'nas' && !isOnNas(t)) return false;
    if (f.where === 'ondemand' && isOnNas(t)) return false;
    return true;
  });
  out = sortTitles(out, f.sort ?? 'popular');
  return out;
}

/** a title's release day for ordering: its own date when known, else 1 July of its year (mid-year), else the far future */
const dayOf = (t: TitleSummary): string => t.released ?? t.releaseDate ?? (t.year ? `${t.year}-07-01` : '9999-12-31');

function sortTitles(items: TitleSummary[], sort: NonNullable<BrowseFilters['sort']>): TitleSummary[] {
  const a = [...items];
  switch (sort) {
    case 'newest':
      return a.sort((x, y) => dayOf(y).localeCompare(dayOf(x)) || (y.popularity ?? 0) - (x.popularity ?? 0));
    case 'oldest':
      // release order to the day (Iron Man before The Incredible Hulk, both 2008); a title with no date sorts by its year
      return a.sort((x, y) => dayOf(x).localeCompare(dayOf(y)) || (y.popularity ?? 0) - (x.popularity ?? 0));
    case 'az':
      return a.sort((x, y) => x.title.replace(/^the /i, '').localeCompare(y.title.replace(/^the /i, '')));
    case 'score':
      return a.sort((x, y) => (y.score ?? 0) - (x.score ?? 0));
    case 'added':
      return a.sort((x, y) => (y.addedOn ?? '').localeCompare(x.addedOn ?? ''));
    default:
      return a.sort((x, y) => (y.popularity ?? 0) - (x.popularity ?? 0));
  }
}

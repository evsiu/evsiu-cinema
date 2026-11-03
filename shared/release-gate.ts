// "Not released yet": pure release-date logic shared by the Prepare screen (prepare-stage.ts), the Researcher (research.ts), the
// findable availability filter and the daily wanted sweeper. A title that cannot exist on any indexer yet (cinema-only, announced,
// a future air date) must never spend indexer budget, never be blocklisted or flagged unavailable, and is retried once a source can exist.
//
// Radarr MovieResource: isAvailable (computed by Radarr from minimumAvailability), minimumAvailability (announced | inCinemas | released),
//   inCinemas / digitalRelease / physicalRelease (ISO dates), status (tba | announced | inCinemas | released | deleted).
//   Semantics (Radarr MovieService): announced → always available; inCinemas → once inCinemas has passed; released → once a digital or
//   physical release has passed (without either: 90 days after inCinemas).
// Sonarr EpisodeResource: airDateUtc, hasFile, monitored.

export interface RadarrMovieDates {
  isAvailable?: boolean;
  minimumAvailability?: string | null;
  status?: string | null;
  inCinemas?: string | null;
  digitalRelease?: string | null;
  physicalRelease?: string | null;
  hasFile?: boolean;
}
export interface SonarrEpisodeDates {
  airDateUtc?: string | null;
  hasFile?: boolean;
}
export interface ReleaseGate {
  /** no indexer can have it yet: do not search, do not count a try, do not blocklist, do not cache "unavailable" for long */
  unreleased: boolean;
  /** the day it can exist (ISO date, YYYY-MM-DD), when known */
  date?: string;
}

const ms = (s?: string | null): number => (s ? Date.parse(s) || 0 : 0);
const NINETY_DAYS = 90 * 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-20" → "Nov 20, 2026" (UTC; deterministic on server and in the browser) */
export function formatReleaseDate(iso?: string): string {
  const d = iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : undefined;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** the message the Prepare screen shows */
export const notReleasedMessage = (date?: string): string => (date ? `Not released yet — ${formatReleaseDate(date)}` : 'Not released yet');

/** the day a movie becomes available under its minimumAvailability (undefined: unknown); only future days are interesting to callers */
function movieAvailableAt(m: RadarrMovieDates): number | undefined {
  const cinema = ms(m.inCinemas);
  const web = [ms(m.digitalRelease), ms(m.physicalRelease)].filter(Boolean);
  const earliestWeb = web.length ? Math.min(...web) : 0;
  const mode = (m.minimumAvailability ?? 'released').toLowerCase();
  if (mode === 'announced') return 0;
  if (mode === 'incinemas') return cinema || earliestWeb || undefined;
  // 'released'
  if (earliestWeb) return earliestWeb;
  return cinema ? cinema + NINETY_DAYS : undefined;
}

export function movieGate(m: RadarrMovieDates | undefined, now: number): ReleaseGate {
  if (!m || m.hasFile) return { unreleased: false };
  const at = movieAvailableAt(m);
  // Radarr's own verdict wins when it says "available" (isAvailable true); it says false only for a date still ahead
  if (m.isAvailable === true) return { unreleased: false };
  if (m.isAvailable === false) {
    // the day, when a date ahead is known
    const ahead = [ms(m.inCinemas), ms(m.digitalRelease), ms(m.physicalRelease), at ?? 0].filter((x) => x > now);
    const day = at && at > now ? at : ahead.length ? Math.min(...ahead) : undefined;
    return { unreleased: true, date: day ? new Date(day).toISOString().slice(0, 10) : undefined };
  }
  // isAvailable absent (older Radarr / a trimmed row): decide from the dates
  if (at !== undefined && at > now) return { unreleased: true, date: new Date(at).toISOString().slice(0, 10) };
  return { unreleased: false };
}

export function episodeGate(e: SonarrEpisodeDates | undefined, now: number): ReleaseGate {
  if (!e || e.hasFile) return { unreleased: false };
  const at = ms(e.airDateUtc);
  return at > now ? { unreleased: true, date: new Date(at).toISOString().slice(0, 10) } : { unreleased: false };
}

/** TMDB's release date (YYYY-MM-DD) is a day-granular hint used only where Radarr is not asked: a day in the future = not released */
export function tmdbDateGate(releaseDate: string | undefined | null, now: number): ReleaseGate {
  const at = ms(releaseDate);
  return at > now ? { unreleased: true, date: String(releaseDate).slice(0, 10) } : { unreleased: false };
}

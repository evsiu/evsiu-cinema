import { soonLabel } from './facts';
import { MONTHS } from './release';

// "Not released yet": pure release-date logic shared by the Prepare screen (prepare-stage.ts), the Researcher (research.ts), the
// findable availability filter and the daily wanted sweeper. A title that cannot exist on any indexer yet (cinema-only, announced,
// a future air date) must never spend indexer budget, never be blocklisted or flagged unavailable, and is retried once a source can exist.
//
// Radarr MovieResource: isAvailable (computed by Radarr from minimumAvailability), minimumAvailability (announced | inCinemas | released),
//   inCinemas / digitalRelease / physicalRelease (ISO dates), status (tba | announced | inCinemas | released | deleted).
//   Semantics (Radarr MovieService): announced → always available; inCinemas → once inCinemas has passed; released → once a digital or
//   physical release has passed (without either: 90 days after inCinemas).
//   Only the last one counts here, whatever the movie's own setting says: a film is out once it is out for HOME viewing. minimumAvailability
//   is a per-server setting, and Radarr skips its availability check for a search someone asked for, so neither can be relied on
//   (Edison, 26 Dec 2026: a friend's server loaded a cinema recording of a film still in cinemas).
// Sonarr EpisodeResource: airDate (the calendar day), airDateUtc, hasFile, monitored. airDateUtc is only that day plus the SERIES' usual air
//   time, so it is wrong for an episode that drops at another hour (Harry Potter, 25 Dec 2026: out at 3 AM ET, Sonarr said 8 PM ET, which in
//   UTC is even the next day). The day decides, never the hour, and the day shown is airDate.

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
  /** the calendar day it airs, YYYY-MM-DD */
  airDate?: string | null;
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
const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** "2026-11-20" → "Nov 20, 2026" (UTC; deterministic on server and in the browser) */
export function formatReleaseDate(iso?: string): string {
  const d = iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : undefined;
  if (!d || Number.isNaN(d.getTime())) return '';
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** the message the Prepare screen shows */
export const notReleasedMessage = (date?: string): string => (date ? `Not released yet — ${formatReleaseDate(date)}` : 'Not released yet');

/** the day a film is out for home viewing: its first digital / disc release, else 90 days after cinemas (undefined: no date known) */
function homeReleaseAt(home: number[], cinema: number): number | undefined {
  const known = home.filter(Boolean);
  if (known.length) return Math.min(...known);
  return cinema ? cinema + NINETY_DAYS : undefined;
}

export function movieGate(m: RadarrMovieDates | undefined, now: number): ReleaseGate {
  if (!m || m.hasFile) return { unreleased: false };
  const at = homeReleaseAt([ms(m.digitalRelease), ms(m.physicalRelease)], ms(m.inCinemas));
  if (at !== undefined && at > now) return { unreleased: true, date: isoDay(at) };
  // no date says "still ahead", but Radarr does (isAvailable false): believed. Its "available" is not proof (see the top of this file)
  if (m.isAvailable === false) return { unreleased: true, date: undefined };
  // no date at all, and Radarr knows the film is not out
  if (at === undefined && /^(tba|announced|inCinemas)$/i.test(m.status ?? '')) return { unreleased: true, date: undefined };
  return { unreleased: false };
}

/** TMDB's release list of a film (Seerr's movie detail carries it): type 1-3 cinemas, 4 digital, 5 disc, 6 TV */
export type TmdbReleases = { results?: { release_dates?: { type?: number; release_date?: string }[] }[] };

/** the same rule from TMDB's dates, for a film Radarr does not know yet. Only a bare date and no list: that date decides */
export function tmdbHomeGate(releaseDate: string | undefined | null, releases: TmdbReleases | undefined, now: number): ReleaseGate {
  const rows = (releases?.results ?? []).flatMap((r) => r.release_dates ?? []).filter((x) => ms(x.release_date));
  if (!rows.length) return tmdbDateGate(releaseDate, now);
  const of = (min: number, max: number) => rows.filter((x) => (x.type ?? 0) >= min && (x.type ?? 0) <= max).map((x) => ms(x.release_date));
  const cinemas = of(1, 3);
  const at = homeReleaseAt(of(4, 6), cinemas.length ? Math.min(...cinemas) : ms(releaseDate));
  return at !== undefined && at > now ? { unreleased: true, date: isoDay(at) } : { unreleased: false };
}

export function episodeGate(e: SonarrEpisodeDates | undefined, now: number): ReleaseGate {
  if (!e || e.hasFile) return { unreleased: false };
  const day = ms(e.airDate?.slice(0, 10)); // the start of its day (UTC), the same rule the title page uses (tmdbDateGate)
  const at = Math.min(day || Infinity, ms(e.airDateUtc) || Infinity);
  return at < Infinity && at > now ? { unreleased: true, date: new Date(day || at).toISOString().slice(0, 10) } : { unreleased: false };
}

/** its day has come (episodeGate lets it through) but Sonarr's usual hour has not: a copy may exist, or may still be hours away */
export const airsLaterToday = (e: SonarrEpisodeDates, now: number): boolean => !e.hasFile && !episodeGate(e, now).unreleased && ms(e.airDateUtc) > now;

/** TMDB's release date (YYYY-MM-DD) is a day-granular hint used only where Radarr is not asked: a day in the future = not released */
export function tmdbDateGate(releaseDate: string | undefined | null, now: number): ReleaseGate {
  const at = ms(releaseDate);
  return at > now ? { unreleased: true, date: String(releaseDate).slice(0, 10) } : { unreleased: false };
}

// ---------- what the web sees (TitleSummary.unreleased / Episode.unreleased) ----------
export interface UnreleasedInfo {
  until?: string;
  label: string;
}

/** a gate that says "not out" → the DTO field (undefined when the title is out) */
export function unreleasedFrom(g: ReleaseGate): UnreleasedInfo | undefined {
  return g.unreleased ? { ...(g.date ? { until: g.date } : {}), label: notReleasedMessage(g.date) } : undefined;
}

/**
 * Still unreleased *now*? A cached page keeps the field after the day has come, so the UI asks again with today's date
 * (the day itself counts as out). No date = unknown release = stays unreleased until the server drops the field.
 */
export function isUnreleased(x: { unreleased?: UnreleasedInfo } | undefined | null, now: number = Date.now()): boolean {
  const u = x?.unreleased;
  if (!u) return false;
  if (!u.until) return true;
  const at = Date.parse(`${u.until.slice(0, 10)}T00:00:00Z`);
  return !(at <= now);
}

/** the label to show for an unreleased item ('' when it is out) */
export function unreleasedLabel(x: { unreleased?: UnreleasedInfo } | undefined | null, now: number = Date.now()): string {
  return isUnreleased(x, now) ? x!.unreleased!.label : '';
}

/** short badge text for a tile: "Coming Nov 20" (from the date), "Coming soon" without one */
export function comingBadge(x: { unreleased?: UnreleasedInfo } | undefined | null, now: number = Date.now()): string {
  if (!isUnreleased(x, now)) return '';
  return soonLabel(x!.unreleased!.until, new Date(now)) ?? 'Coming soon';
}

/**
 * The gate for something offered to play / get that is not on the NAS: a movie's TMDB date (future = not out), an episode's air
 * date. `onNas` (ready / partial) items are never gated. Radarr's own verdict (arrtruth movieGates) overrides this where known.
 */
export function tmdbUnreleased(date: string | undefined | null, onNas: boolean, now: number): UnreleasedInfo | undefined {
  if (onNas) return undefined;
  return unreleasedFrom(tmdbDateGate(date, now));
}

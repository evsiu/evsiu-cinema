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

// ---------- films: one verdict from every source ----------
// No single source is trusted (Edison, 26 Dec 2026: "the dates cannot always be trusted"). Radarr's dates, TMDB's release list and the streaming
// services that carry the film are read side by side. One of them showing a home release is enough to count as out, whatever a later or missing
// date elsewhere says. A copy turning up on an indexer is never evidence: that is how a cinema recording got in.

/** which rule decided (kept with every refusal, so a wrong one can be explained later) */
export type FilmRule =
  | 'has-file' | 'home-date-passed' | 'on-streaming' | 'marked-out' | 'long-after-cinemas' | 'no-answer' | 'nothing-ahead' // out
  | 'only-in-cinemas' | 'before-cinemas' // not out, and every source agrees: cannot be marked as out
  | 'cinema-dates-disagree' | 'home-date-ahead' | 'date-unclear' | 'radarr-says-not-out' | 'no-date'; // not out, but the dates may be wrong

/** what TMDB says about a film's release (tmdbFacts) */
export interface TmdbFacts {
  /** first digital, disc or TV date */
  home?: string;
  /** first cinema date (a festival premiere only when there is nothing else) */
  cinema?: string;
  /** a release date that does not say what kind it is (no release list) */
  bare?: string;
  /** services that stream it now, as part of a subscription */
  streaming?: string[];
}
/** one source's answer, as kept with a refusal */
export interface SourceAnswer {
  source: 'Radarr' | 'TMDB' | 'Streaming services';
  home?: string;
  cinema?: string;
  note?: string;
}
export interface FilmVerdict extends ReleaseGate {
  rule: FilmRule;
  sources: SourceAnswer[];
  /** `date` is only the 90-day guess, not a date any source gave */
  guess?: boolean;
  /** not out, but the dates are missing, wrong or in conflict: a person may say it is already out */
  canMark?: boolean;
}

/** TMDB's release list of a film (Seerr's movie detail carries it): type 1 premiere, 2-3 cinemas, 4 digital, 5 disc, 6 TV */
export type TmdbReleases = { results?: { release_dates?: { type?: number; release_date?: string }[] }[] };
/** Seerr's watchProviders (TMDB / JustWatch). `buy` is not read: a store lists a pre-order there before the film is out */
export type WatchProviders = { iso_3166_1?: string; flatrate?: { name?: string }[] }[];

export function tmdbFacts(releaseDate: string | undefined | null, releases?: TmdbReleases, providers?: WatchProviders): TmdbFacts {
  const rows = (releases?.results ?? []).flatMap((r) => r.release_dates ?? []).filter((x) => ms(x.release_date));
  const first = (...types: number[]) => {
    const at = rows.filter((x) => types.includes(x.type ?? 0)).map((x) => ms(x.release_date));
    return at.length ? isoDay(Math.min(...at)) : undefined;
  };
  const home = first(4, 5, 6);
  const listed = first(2, 3) ?? first(1);
  const day = ms(releaseDate) ? isoDay(ms(releaseDate)) : undefined;
  const cinema = listed ?? (rows.length && !home ? day : undefined);
  const streaming = [...new Set((Array.isArray(providers) ? providers : []).flatMap((p) => p.flatrate ?? []).map((x) => x.name ?? '').filter(Boolean))].slice(0, 5);
  return { ...(home ? { home } : {}), ...(cinema ? { cinema } : {}), ...(!rows.length && day ? { bare: day } : {}), ...(streaming.length ? { streaming } : {}) };
}

/** is this film out for home viewing, by everything known about it? `marked`: a person said it is (counts only where the dates may be wrong) */
export function filmVerdict(r: RadarrMovieDates | undefined | null, t: TmdbFacts | undefined | null, marked: boolean, now: number): FilmVerdict {
  const radarrHome = [ms(r?.digitalRelease), ms(r?.physicalRelease)].filter(Boolean);
  const sources: SourceAnswer[] = [];
  if (r) sources.push({ source: 'Radarr', ...(radarrHome.length ? { home: isoDay(Math.min(...radarrHome)) } : {}), ...(ms(r.inCinemas) ? { cinema: isoDay(ms(r.inCinemas)) } : {}), note: [r.status ? `status ${r.status}` : '', r.isAvailable === undefined ? '' : r.isAvailable ? 'available' : 'not available'].filter(Boolean).join(', ') || undefined });
  if (t) sources.push({ source: 'TMDB', ...(t.home ? { home: t.home } : {}), ...(t.cinema ? { cinema: t.cinema } : {}), ...(t.bare ? { note: `${t.bare}, kind of release not given` } : {}) });
  if (t) sources.push({ source: 'Streaming services', note: t.streaming?.length ? t.streaming.join(', ') : 'none' });
  const out = (rule: FilmRule): FilmVerdict => ({ unreleased: false, rule, sources });
  if (r?.hasFile) return out('has-file');

  const homes = [...radarrHome, ms(t?.home)].filter(Boolean);
  const home = homes.length ? Math.min(...homes) : 0;
  if (home && home <= now) return out('home-date-passed');
  if (t?.streaming?.length) return out('on-streaming');

  const no = (rule: FilmRule, canMark: boolean, at = home, guess = false): FilmVerdict =>
    canMark && marked ? out('marked-out') : { unreleased: true, date: at ? isoDay(at) : undefined, rule, sources, ...(guess ? { guess } : {}), ...(canMark ? { canMark } : {}) };
  const cinemas = [ms(r?.inCinemas), ms(t?.cinema)].filter(Boolean);
  const recent = cinemas.filter((x) => x + NINETY_DAYS > now);
  const guessed = recent.length ? Math.max(...recent) + NINETY_DAYS : 0;
  if (recent.length) {
    if (recent.length < cinemas.length) return no('cinema-dates-disagree', true, home || guessed, !home);
    return no(Math.min(...recent) > now ? 'before-cinemas' : 'only-in-cinemas', false, home || guessed, !home);
  }
  if (!cinemas.length && /^inCinemas$/i.test(r?.status ?? '')) return no('only-in-cinemas', false);
  if (home) return no('home-date-ahead', true);
  // Radarr's "not available" is believed when no date explains it. Its "available" is not proof (see the top of this file)
  if (r?.isAvailable === false) return no('radarr-says-not-out', true);
  if (cinemas.length) return out('long-after-cinemas');
  if (/^(tba|announced)$/i.test(r?.status ?? '')) return no('no-date', true);
  const bare = ms(t?.bare);
  if (bare > now) return no('home-date-ahead', true, bare);
  // a bare date of the last weeks is as likely the cinema date
  if (bare && bare + NINETY_DAYS > now) return no('date-unclear', true, bare + NINETY_DAYS, true);
  return out(r || bare ? 'nothing-ahead' : 'no-answer');
}

const gateOf = (v: FilmVerdict): ReleaseGate => (v.unreleased ? { unreleased: true, date: v.date } : { unreleased: false });

/** the verdict from Radarr's dates alone */
export const movieGate = (m: RadarrMovieDates | undefined, now: number): ReleaseGate => gateOf(filmVerdict(m, undefined, false, now));

/** the verdict from TMDB alone, for a film Radarr does not know yet */
export const tmdbHomeGate = (releaseDate: string | undefined | null, releases: TmdbReleases | undefined, now: number): ReleaseGate => gateOf(filmVerdict(undefined, tmdbFacts(releaseDate, releases), false, now));

const RULE_TEXT: Record<FilmRule, string> = {
  'has-file': 'It is already here.',
  'home-date-passed': 'A source lists a digital, disc or TV release that has passed.',
  'on-streaming': 'A streaming service has it now.',
  'marked-out': 'Someone marked it as already out.',
  'long-after-cinemas': 'It left cinemas more than 90 days ago.',
  'no-answer': 'No source answered.',
  'nothing-ahead': 'No source says it is still ahead.',
  'only-in-cinemas': 'Every source that has a date says it is still only in cinemas.',
  'before-cinemas': 'It has not reached cinemas yet.',
  'cinema-dates-disagree': 'The sources disagree about its cinema date.',
  'home-date-ahead': 'Its first listed home release is still ahead.',
  'date-unclear': 'Its only date is recent and does not say if it was for cinemas or home.',
  'radarr-says-not-out': 'Radarr says it is not out and no date explains it.',
  'no-date': 'No source has a release date.',
};
export const ruleText = (rule: FilmRule): string => RULE_TEXT[rule];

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
  /** still only in cinemas (every source agrees): said plainly, and it cannot be marked as out */
  cinemas?: boolean;
  /** the date may be wrong: a person may say it is already out */
  canMark?: boolean;
}

/** a gate that says "not out" → the DTO field (undefined when the title is out). A guessed date is never shown */
export function unreleasedFrom(g: ReleaseGate & Partial<Pick<FilmVerdict, 'rule' | 'guess' | 'canMark'>>): UnreleasedInfo | undefined {
  if (!g.unreleased) return undefined;
  const date = g.guess ? undefined : g.date;
  const cinemas = g.rule === 'only-in-cinemas';
  const label = cinemas ? `Still only in cinemas${date ? `. Home release ${formatReleaseDate(date)}` : ''}` : notReleasedMessage(date);
  return { ...(date ? { until: date } : {}), label, ...(cinemas ? { cinemas } : {}), ...(g.canMark ? { canMark: true } : {}) };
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
  return soonLabel(x!.unreleased!.until, new Date(now)) ?? (x!.unreleased!.cinemas ? 'In cinemas' : 'Coming soon');
}

/**
 * The gate for something offered to play / get that is not on the NAS: a movie's TMDB date (future = not out), an episode's air
 * date. `onNas` (ready / partial) items are never gated. The full verdict (filmVerdict) overrides this where more is known.
 */
export function tmdbUnreleased(date: string | undefined | null, onNas: boolean, now: number): UnreleasedInfo | undefined {
  if (onNas) return undefined;
  return unreleasedFrom(tmdbDateGate(date, now));
}

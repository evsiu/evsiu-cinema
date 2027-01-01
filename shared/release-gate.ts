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

// ---------- films: a second look when a date says "not out" ----------
// One wrong or missing date must not hold back a film that is officially out (Edison, 26 Dec 2026: "the dates cannot always be trusted"). When
// the usual gate (Radarr's verdict, else TMDB's date) says "not out", the other sources are read too: one of them showing a home release that
// has passed is enough. A film the usual gate lets through is not touched. A copy on an indexer is never evidence of a release.

/** which rule decided (kept with every refusal, so a wrong one can be explained later) */
export type FilmRule =
  | 'as-listed' | 'home-date-passed' | 'on-streaming' | 'asked' // out
  | 'only-in-cinemas' | 'before-cinemas' // not out, and every source agrees: as listed
  | 'date-ahead' | 'no-date' // not out, and nothing says otherwise
  | 'cinema-dates-disagree' | 'late-date' | 'released-without-date'; // the date can't be trusted: it plays as usual

/** what TMDB says about a film's release (tmdbFacts) */
export interface TmdbFacts {
  /** its main release date, whatever kind that is */
  date?: string;
  /** first digital, disc or TV date */
  home?: string;
  /** first cinema date (a festival premiere only when there is nothing else) */
  cinema?: string;
  /** the last cinema date anywhere, when it differs (countries open a film months apart) */
  cinemaLast?: string;
  /** TMDB's own status is "Released" */
  released?: boolean;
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
  /** every source shows it is still only in cinemas, or not even there */
  cinemaOnly?: boolean;
  /** the usual gate says "not out", but the date is late, missing or in conflict: Play is offered, and pressing it fetches as usual */
  uncertain?: boolean;
  /** uncertain or asked for anyway: the day that was listed */
  listed?: string;
}

/** TMDB's release list of a film (Seerr's movie detail carries it): type 1 premiere, 2-3 cinemas, 4 digital, 5 disc, 6 TV */
export type TmdbReleases = { results?: { release_dates?: { type?: number; release_date?: string }[] }[] };
/** Seerr's watchProviders (TMDB / JustWatch). `buy` is not read: a store lists a pre-order there before the film is out */
export type WatchProviders = { iso_3166_1?: string; flatrate?: { name?: string }[] }[];

export function tmdbFacts(releaseDate: string | undefined | null, releases?: TmdbReleases, providers?: WatchProviders, status?: string): TmdbFacts {
  const rows = (releases?.results ?? []).flatMap((r) => r.release_dates ?? []).filter((x) => ms(x.release_date));
  const days = (...types: number[]) => rows.filter((x) => types.includes(x.type ?? 0)).map((x) => ms(x.release_date));
  const first = (...types: number[]) => {
    const at = days(...types);
    return at.length ? isoDay(Math.min(...at)) : undefined;
  };
  const home = first(4, 5, 6);
  const listed = first(2, 3) ?? first(1);
  const day = ms(releaseDate) ? isoDay(ms(releaseDate)) : undefined;
  // a bare date of an unknown kind is as likely the cinema date
  const cinema = listed ?? (home ? undefined : day);
  const last = days(2, 3).length ? isoDay(Math.max(...days(2, 3))) : undefined;
  const streaming = [...new Set((Array.isArray(providers) ? providers : []).flatMap((p) => p.flatrate ?? []).map((x) => x.name ?? '').filter(Boolean))].slice(0, 5);
  return { ...(day ? { date: day } : {}), ...(home ? { home } : {}), ...(cinema ? { cinema } : {}), ...(last && last !== cinema ? { cinemaLast: last } : {}), ...(/^released$/i.test(status ?? '') ? { released: true } : {}), ...(streaming.length ? { streaming } : {}) };
}

/** is this film out, by everything known about it? `asked`: Play was pressed on it while its date could not be trusted */
export function filmVerdict(r: RadarrMovieDates | undefined | null, t: TmdbFacts | undefined | null, asked: boolean, now: number): FilmVerdict {
  const first = (...d: (string | null | undefined)[]) => { const at = d.map(ms).filter(Boolean); return at.length ? Math.min(...at) : 0; };
  const sources: SourceAnswer[] = [];
  const rHome = first(r?.digitalRelease, r?.physicalRelease);
  if (r) sources.push({ source: 'Radarr', ...(rHome ? { home: isoDay(rHome) } : {}), ...(ms(r.inCinemas) ? { cinema: isoDay(ms(r.inCinemas)) } : {}), note: [r.status ? `status ${r.status}` : '', r.isAvailable === undefined ? '' : r.isAvailable ? 'available' : 'not available'].filter(Boolean).join(', ') || undefined });
  if (t) sources.push({ source: 'TMDB', ...(t.home ? { home: t.home } : {}), ...(t.cinema ? { cinema: t.cinema } : {}), ...(t.released ? { note: 'status Released' } : {}) });
  if (t) sources.push({ source: 'Streaming services', note: t.streaming?.length ? t.streaming.join(', ') : 'none' });

  const home = first(r?.digitalRelease, r?.physicalRelease, t?.home);
  const homeOut = home > 0 && home <= now;
  const cinemas = [ms(r?.inCinemas), ms(t?.cinema)].filter(Boolean);
  const recent = cinemas.filter((x) => x + NINETY_DAYS > now);
  const cinemaOnly = !homeOut && !t?.streaming?.length && (cinemas.length ? recent.length === cinemas.length || ms(t?.cinemaLast) + NINETY_DAYS > now : /^inCinemas$/i.test(r?.status ?? ''));
  const out = (rule: FilmRule): FilmVerdict => ({ unreleased: false, rule, sources, ...(cinemaOnly ? { cinemaOnly } : {}) });

  const gate = r ? movieGate(r, now) : tmdbDateGate(t?.date, now);
  if (!gate.unreleased) return out('as-listed');
  if (homeOut) return out('home-date-passed');
  if (t?.streaming?.length) return out('on-streaming');
  if (cinemaOnly) return { ...gate, rule: recent.length && Math.min(...recent) > now ? 'before-cinemas' : 'only-in-cinemas', sources, cinemaOnly };
  // something has to speak against the date: its cinema run is long over, or TMDB calls it released. Else every source agrees: not out
  if (!cinemas.length && !t?.released) return { ...gate, rule: gate.date ? 'date-ahead' : 'no-date', sources };
  const listed = gate.date ? { listed: gate.date } : {};
  if (asked) return { ...out('asked'), ...listed };
  return { ...gate, rule: recent.length ? 'cinema-dates-disagree' : gate.date ? 'late-date' : 'released-without-date', sources, uncertain: true, ...listed };
}

const RULE_TEXT: Record<FilmRule, string> = {
  'as-listed': 'Its listed date has passed.',
  'home-date-passed': 'A source lists a digital, disc or TV release that has passed.',
  'on-streaming': 'A streaming service has it now.',
  asked: 'Its date could not be trusted and someone pressed Play.',
  'only-in-cinemas': 'Every source that has a date says it is still only in cinemas.',
  'before-cinemas': 'It has not reached cinemas yet.',
  'cinema-dates-disagree': 'The sources disagree about its cinema date.',
  'date-ahead': 'Its listed release is still ahead.',
  'no-date': 'No source has a release date for it.',
  'late-date': 'Its listed date is still ahead, but another source says it came out.',
  'released-without-date': 'TMDB calls it released, but no source has a date.',
};
export const ruleText = (rule: FilmRule): string => RULE_TEXT[rule];

/** an episode dated ahead although a later one of its season has aired: that date can't be trusted */
export function episodeDateDoubtful(season: { number: number; airDate?: string | null }[], number: number, now: number): boolean {
  const own = season.find((x) => x.number === number);
  return ms(own?.airDate) > now && season.some((x) => x.number > number && ms(x.airDate) > 0 && ms(x.airDate) <= now);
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

/** the words of a Play button that waits for an episode: "S2 E3 · Coming Jan 2" ('' once it is out) */
export function comingEpisode(e: { season: number; number: number; unreleased?: UnreleasedInfo } | undefined | null, now: number = Date.now()): string {
  const soon = comingBadge(e, now);
  return soon ? `S${e!.season} E${e!.number} · ${soon}` : '';
}

/**
 * The gate for something offered to play / get that is not on the NAS: a movie's TMDB date (future = not out), an episode's air
 * date. `onNas` (ready / partial) items are never gated. Radarr's own verdict (arrtruth movieGates) overrides this where known.
 */
export function tmdbUnreleased(date: string | undefined | null, onNas: boolean, now: number): UnreleasedInfo | undefined {
  if (onNas) return undefined;
  return unreleasedFrom(tmdbDateGate(date, now));
}

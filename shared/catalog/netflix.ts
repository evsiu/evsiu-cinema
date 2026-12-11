// Netflix's official weekly Top 10 (Tudum): TSV parsing, picking the latest week for a country, and matching the
// titles (Netflix publishes titles only) to TMDB entries by normalized title.
// Formats (header rows, tab-separated), as published at https://www.netflix.com/tudum/top10/data/:
//   all-weeks-countries.tsv: country_name, country_iso2, week, category[Films|TV], weekly_rank, show_title, season_title, cumulative_weeks_in_top_10
//   all-weeks-global.tsv:    week, category[Films (English)|Films (Non-English)|TV (English)|TV (Non-English)], weekly_rank, show_title, season_title, weekly_hours_viewed, runtime, weekly_views, cumulative_weeks_in_top_10
//   most-popular.tsv:        category, rank, show_title, season_title, hours_viewed_first_91_days, runtime, views_first_91_days

export const NETFLIX_TSV = {
  countries: 'https://www.netflix.com/tudum/top10/data/all-weeks-countries.tsv',
  global: 'https://www.netflix.com/tudum/top10/data/all-weeks-global.tsv',
  mostPopular: 'https://www.netflix.com/tudum/top10/data/most-popular.tsv',
} as const;

export interface NetflixEntry {
  rank: number;
  title: string;
  season?: string;
  kind: 'movie' | 'tv';
  /** English / Non-English (global lists only) */
  english?: boolean;
  weeksInTop10?: number;
  views?: number;
}

export interface NetflixWeek {
  week: string;
  country?: string;
  films: NetflixEntry[];
  tv: NetflixEntry[];
}

export interface NetflixGlobalWeek {
  week: string;
  filmsEn: NetflixEntry[];
  filmsNonEn: NetflixEntry[];
  tvEn: NetflixEntry[];
  tvNonEn: NetflixEntry[];
}

export class TsvFormatError extends Error {}

/** Split a TSV into header-keyed rows. Tolerates CRLF, a BOM, trailing blank lines and quoted fields without tabs. */
export function parseTsv(text: string, required: string[]): Record<string, string>[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) throw new TsvFormatError('empty TSV');
  const header = lines[0].split('\t').map((h) => h.trim().toLowerCase());
  const missing = required.filter((r) => !header.includes(r));
  if (missing.length) throw new TsvFormatError(`TSV header missing ${missing.join(', ')} (got ${header.join(', ')})`);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split('\t');
    const row: Record<string, string> = {};
    header.forEach((h, j) => (row[h] = unquote(cells[j] ?? '')));
    rows.push(row);
  }
  return rows;
}

const unquote = (s: string) => {
  const t = s.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/""/g, '"') : t;
};

const num = (s: string | undefined) => {
  const n = Number(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
};
const season = (s: string | undefined) => {
  const t = (s ?? '').trim();
  return t && t.toUpperCase() !== 'N/A' ? t : undefined;
};

/** all-weeks-countries.tsv → the latest week for one country (ISO2), ranks sorted. */
export function parseCountriesTsv(text: string, iso2 = 'US', week?: string): NetflixWeek {
  const rows = parseTsv(text, ['country_iso2', 'week', 'category', 'weekly_rank', 'show_title', 'season_title']).filter((r) => r.country_iso2.toUpperCase() === iso2.toUpperCase());
  const w = week ?? latest(rows.map((r) => r.week));
  const inWeek = rows.filter((r) => r.week === w);
  const entry = (r: Record<string, string>, kind: 'movie' | 'tv'): NetflixEntry => ({ rank: num(r.weekly_rank) ?? 99, title: r.show_title, season: season(r.season_title), kind, weeksInTop10: num(r.cumulative_weeks_in_top_10) });
  return {
    week: w,
    country: iso2.toUpperCase(),
    films: inWeek.filter((r) => /^films$/i.test(r.category)).map((r) => entry(r, 'movie')).sort(byRank),
    tv: inWeek.filter((r) => /^tv$/i.test(r.category)).map((r) => entry(r, 'tv')).sort(byRank),
  };
}

/** all-weeks-global.tsv → the latest week's four lists. */
export function parseGlobalTsv(text: string, week?: string): NetflixGlobalWeek {
  const rows = parseTsv(text, ['week', 'category', 'weekly_rank', 'show_title', 'season_title']);
  const w = week ?? latest(rows.map((r) => r.week));
  const inWeek = rows.filter((r) => r.week === w);
  const pick = (cat: RegExp, kind: 'movie' | 'tv', english: boolean) =>
    inWeek
      .filter((r) => cat.test(r.category))
      .map((r) => ({ rank: num(r.weekly_rank) ?? 99, title: r.show_title, season: season(r.season_title), kind, english, weeksInTop10: num(r.cumulative_weeks_in_top_10), views: num(r.weekly_views) }))
      .sort(byRank);
  return {
    week: w,
    filmsEn: pick(/^films \(english\)$/i, 'movie', true),
    filmsNonEn: pick(/^films \(non-english\)$/i, 'movie', false),
    tvEn: pick(/^tv \(english\)$/i, 'tv', true),
    tvNonEn: pick(/^tv \(non-english\)$/i, 'tv', false),
  };
}

const byRank = (a: NetflixEntry, b: NetflixEntry) => a.rank - b.rank;
const latest = (weeks: string[]) => weeks.reduce((m, w) => (w > m ? w : m), '');

/** The next Netflix publication after `from` (Tuesdays; refresh at 18:00 UTC), for the weekly cache. */
export function nextNetflixRefresh(from: Date): Date {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 18, 0, 0));
  const add = (2 - d.getUTCDay() + 7) % 7; // Tuesday = 2
  d.setUTCDate(d.getUTCDate() + add);
  if (d.getTime() <= from.getTime()) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

/**
 * The chart week that should be out at `now`: Netflix's weeks end on a Sunday and are published on the Tuesday after (read from 18:00 UTC).
 * A server that read the files before Netflix had published them holds last week's chart: it must ask again (hourly), not keep it until next
 * Tuesday while every other server shows the new week.
 */
export function expectedNetflixWeek(now: Date): string {
  const last = nextNetflixRefresh(new Date(now.getTime() - 7 * 86_400_000));
  const tue = last.getTime() + 7 * 86_400_000 <= now.getTime() ? new Date(last.getTime() + 7 * 86_400_000) : last;
  return new Date(tue.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
}

// ---------- title matching ----------

/** Normalize a title for matching: case, diacritics, punctuation, "&"/"and", curly quotes, a leading article. */
export function normTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”]/g, '"')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

/** letters and digits only, no spaces: "Spider-Man" and "Spiderman" are the same word to a viewer (kept to 5+ characters so short titles never merge) */
const squash = (n: string) => n.replace(/ /g, '');

/** the same title after normalisation, tolerating a hyphen / space difference in a longer name */
export function sameTitle(a: string, b: string): boolean {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x || !y) return !x && !y && a.trim().toLowerCase() === b.trim().toLowerCase(); // non-Latin titles normalise to nothing: compare them as written
  return x === y || (x.length >= 5 && squash(x) === squash(y));
}

const SUBTITLE_SPLIT = /\s*(?::|\s[-\u2013\u2014]\s)\s*/;

/** the part of a title before its subtitle: "Lagaan: Once Upon a Time in India" -> "Lagaan", "Pushpa: The Rise - Part 1" -> "Pushpa" */
export function titleHead(s: string): string {
  return s.split(SUBTITLE_SPLIT)[0]!.trim();
}

/**
 * Looser than sameTitle for curated lists: the same title, or the same title with a different / missing subtitle
 * ("Lagaan" vs "Lagaan: Once Upon a Time in India", "Ponniyin Selvan: Part One" vs "Ponniyin Selvan: I"). At least one side must
 * carry a subtitle separator (so "Halloween" never matches "Halloween II" or "Halloween Kills") and the head must be 4+ characters.
 * Callers pair it with a year check: a franchise's sequels differ by year.
 */
export function looseTitle(a: string, b: string): boolean {
  if (sameTitle(a, b)) return true;
  const ha = titleHead(a);
  const hb = titleHead(b);
  if (ha === a.trim() && hb === b.trim()) return false;
  return normTitle(ha).length >= 4 && sameTitle(ha, hb);
}

/** the search queries to try for a curated title, best first: as written, then without its subtitle / part marker */
export function titleQueries(title: string): string[] {
  const head = titleHead(title);
  return head && head !== title.trim() && normTitle(head).length >= 4 ? [title, head] : [title];
}

/** the shorter title sits inside the longer one on word boundaries ("love is" is not inside "glove island") */
function wordsInside(a: string, b: string): boolean {
  return ` ${b} `.includes(` ${a} `);
}

/** Netflix's global TV list folds the season into the title ("The Gentlemen (S2)"); split it off. */
export function splitSeason(title: string): { title: string; season?: string } {
  const m = title.match(/^(.*?)\s*\((?:S|Season\s*)(\d+)\)\s*$/i);
  if (m) return { title: m[1], season: `Season ${Number(m[2])}` };
  const l = title.match(/^(.*?):\s*(Limited Series|Season \d+|Part \d+)$/i);
  if (l) return { title: l[1], season: l[2] };
  return { title };
}

export interface MatchCandidate {
  id: number;
  kind: 'movie' | 'tv';
  title: string;
  originalTitle?: string;
  /** release / first-air date (ISO) */
  date?: string;
  popularity?: number;
  /** the candidate is known to stream on the chart's service (e.g. it is in that service's TMDB watch-provider list) */
  onService?: boolean;
}

/** What a chart entry says about the title beyond its name. */
export interface MatchHints {
  /** "Season 3", "Limited Series", "Collection 14", "September 28, 2026" … */
  season?: string;
  /** chart week (ISO yyyy-mm-dd) */
  week?: string;
}

const yearOf = (d?: string) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : undefined);

/**
 * Pick the TMDB entry for a Netflix title. Netflix publishes the title, the media type and a season label only, so:
 * same media type and an exact normalized title (or original title) are required; among those, a candidate known to
 * be on the service wins, then one whose date fits the chart (a film or a first season / limited series charting now
 * is almost always recent — "East of Eden: Limited Series" is the new series, not the 1981 one; a "Season 4" show
 * premiered at least three years earlier), then popularity. Returns undefined rather than guessing when nothing
 * matches exactly.
 */
export function matchTitle(e: Pick<NetflixEntry, 'title' | 'kind'> & MatchHints, results: MatchCandidate[]): MatchCandidate | undefined {
  const split = splitSeason(e.title);
  const want = normTitle(split.title);
  if (!split.title.trim()) return undefined;
  const same = results.filter((r) => r.kind === e.kind && (sameTitle(r.title, split.title) || (r.originalTitle !== undefined && sameTitle(r.originalTitle, split.title))));
  const season0 = e.season ?? split.season;
  const weekYear0 = yearOf(e.week);
  if (!same.length) {
    // no exact title: Netflix's chart name and TMDB's differ by a prefix / subtitle ("Terry McMillan Presents: Preach, Pray, Love"
    // vs "Preach, Pray, Love") — take the most popular same-kind result whose title is wholly inside the other, never a shorter-than-2-word guess
    if (want.split(' ').length < 2) return undefined;
    const near = results.filter((r) => {
      if (r.kind !== e.kind) return false;
      const t = normTitle(r.title);
      return t.split(' ').length >= 2 && (wordsInside(t, want) || wordsInside(want, t));
    });
    // the fewest extra words first ("Love Is Blind" before its "Love Is Blind: Brazil" spin-off), a date that fits the chart week, then popularity
    const extra = (r: MatchCandidate) => Math.abs(normTitle(r.title).split(' ').length - want.split(' ').length);
    const fresh0 = e.kind === 'movie' || !season0 || /^season 1$/i.test(season0) || /limited series|miniseries/i.test(season0);
    const near0 = (r: MatchCandidate) => {
      const y = yearOf(r.date);
      return weekYear0 !== undefined && y !== undefined && fresh0 && y >= weekYear0 - 2 && y <= weekYear0 ? 1 : 0;
    };
    return near.sort((a, b) => (b.onService ? 1 : 0) - (a.onService ? 1 : 0) || near0(b) - near0(a) || extra(a) - extra(b) || (b.popularity ?? 0) - (a.popularity ?? 0) || a.id - b.id)[0];
  }
  const season = e.season ?? split.season;
  const weekYear = yearOf(e.week);
  const n = season?.match(/^season (\d+)$/i) ? Number(season.match(/(\d+)/)![1]) : undefined;
  const fresh = e.kind === 'movie' || !season || n === 1 || /limited series|miniseries/i.test(season);
  const fits = (r: MatchCandidate): number => {
    const y = yearOf(r.date);
    if (weekYear === undefined || y === undefined) return 0;
    if (fresh) return y >= weekYear - 2 && y <= weekYear ? 1 : 0;
    if (n !== undefined) return y <= weekYear - (n - 1) + 1 ? 1 : 0;
    return 0;
  };
  const score = (r: MatchCandidate) => (r.onService ? 4 : 0) + fits(r) * 2;
  return [...same].sort((a, b) => score(b) - score(a) || (b.popularity ?? 0) - (a.popularity ?? 0) || a.id - b.id)[0];
}

/** the cache key of a chart title; a non-Latin title (which normalises to nothing) keeps its own text so two never share one entry */
export const netflixKey = (e: Pick<NetflixEntry, 'title' | 'kind'>) => {
  const t = splitSeason(e.title).title;
  return `t:${e.kind}:${normTitle(t) || t.trim().toLowerCase()}`;
};

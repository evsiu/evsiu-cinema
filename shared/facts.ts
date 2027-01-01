// Round 20: the TMDB facts a title page can show beyond the basics — read from the Seerr detail the app already fetches
// (no extra upstream call): status, original title / language, countries, budget / revenue, studios / networks, keywords,
// the TMDB score, release dates, the next episode, and the YouTube videos that aren't the main trailer. Pure functions:
// the same mapping serves the BFF and the tests; every field is optional because TMDB's data is patchy.
import type { TitleFacts, TitleVideo } from './types';
import { dayKey, MONTHS, prettyDay } from './release';

type Named = { id?: number; name?: string };
interface DetailLike {
  status?: string;
  originalTitle?: string;
  originalName?: string;
  originalLanguage?: string;
  homepage?: string;
  voteAverage?: number;
  voteCount?: number;
  budget?: number;
  revenue?: number;
  keywords?: Named[];
  productionCompanies?: Named[];
  productionCountries?: { iso_3166_1?: string; name?: string }[];
  spokenLanguages?: { iso_639_1?: string; name?: string; englishName?: string }[];
  networks?: Named[];
  externalIds?: { imdbId?: string };
  releases?: { results?: { iso_3166_1?: string; release_dates?: { type?: number; release_date?: string }[] }[] };
  nextEpisodeToAir?: { seasonNumber?: number; episodeNumber?: number; airDate?: string; name?: string } | null;
  lastEpisodeToAir?: { airDate?: string } | null;
  numberOfSeasons?: number;
  numberOfEpisodes?: number;
  inProduction?: boolean;
  type?: string;
  relatedVideos?: { key?: string; name?: string; type?: string; site?: string }[];
}

const named = (xs: Named[] | undefined, max: number): { id: number; name: string }[] =>
  (xs ?? []).filter((x): x is { id: number; name: string } => typeof x.id === 'number' && !!x.name).slice(0, max);

/** a language code → its English name ("ja" → "Japanese"); falls back to the code */
export function languageName(code: string | undefined): string | undefined {
  if (!code || code === 'xx') return undefined;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s);

/** US (else the first country) theatrical / digital / physical dates: TMDB release types 3, 4, 5 (2 = limited theatrical) */
export function releaseDates(d: DetailLike): TitleFacts['releases'] {
  const all = d.releases?.results ?? [];
  const c = all.find((r) => r.iso_3166_1 === 'US') ?? all[0];
  if (!c) return undefined;
  const first = (types: number[]) => (c.release_dates ?? []).filter((x) => x.type !== undefined && types.includes(x.type) && isDate(x.release_date)).map((x) => x.release_date!.slice(0, 10)).sort()[0];
  const out = { theatrical: first([2, 3]), digital: first([4]), physical: first([5]) };
  return out.theatrical || out.digital || out.physical ? out : undefined;
}

export function titleFacts(kind: 'movie' | 'show', d: DetailLike): TitleFacts {
  const next = d.nextEpisodeToAir;
  const facts: TitleFacts = {
    status: d.status || undefined,
    originalTitle: d.originalTitle ?? d.originalName,
    originalLanguage: languageName(d.originalLanguage),
    originalLang: d.originalLanguage && d.originalLanguage !== 'xx' ? d.originalLanguage : undefined,
    countries: (d.productionCountries ?? []).map((c) => c.name).filter((n): n is string => !!n).slice(0, 4),
    spokenLanguages: (d.spokenLanguages ?? []).map((l) => l.englishName ?? l.name).filter((n): n is string => !!n).slice(0, 5),
    companies: named(d.productionCompanies, 4),
    networks: named(d.networks, 3),
    keywords: (d.keywords ?? []).map((k) => k.name).filter((n): n is string => !!n).slice(0, 12),
    score: typeof d.voteAverage === 'number' && (d.voteCount ?? 0) > 0 ? Math.round(d.voteAverage * 10) / 10 : undefined,
    votes: d.voteCount || undefined,
    imdbId: /^tt\d+$/.test(d.externalIds?.imdbId ?? '') ? d.externalIds!.imdbId : undefined,
    homepage: /^https?:\/\//.test(d.homepage ?? '') ? d.homepage : undefined,
  };
  if (kind === 'movie') {
    if ((d.budget ?? 0) > 0) facts.budget = d.budget;
    if ((d.revenue ?? 0) > 0) facts.revenue = d.revenue;
    facts.releases = releaseDates(d);
  } else {
    if (next && isDate(next.airDate)) facts.nextEpisode = { season: next.seasonNumber ?? 0, number: next.episodeNumber ?? 0, airDate: next.airDate.slice(0, 10), title: next.name || undefined };
    if (isDate(d.lastEpisodeToAir?.airDate)) facts.lastAired = d.lastEpisodeToAir!.airDate!.slice(0, 10);
    facts.seasonCount = d.numberOfSeasons || undefined;
    facts.episodeCount = d.numberOfEpisodes || undefined;
    facts.showType = d.type && d.type !== 'Scripted' ? d.type : undefined;
  }
  return facts;
}

const VIDEO_TYPES = new Set(['Trailer', 'Teaser', 'Clip', 'Featurette', 'Behind the Scenes', 'Bloopers', 'Opening Credits']);
/** shelf order: trailers and clips first, then the extras, deleted scenes leading */
const VIDEO_RANK: Record<TitleVideo['type'], number> = { Trailer: 0, Teaser: 1, Clip: 2, 'Opening Credits': 3, 'Deleted Scene': 4, Bloopers: 5, 'Behind the Scenes': 6, Featurette: 7 };
const isExtra = (type: TitleVideo['type']) => VIDEO_RANK[type] >= 4;
/** the most videos one shelf lists */
const SHELF_MAX = 60;

// TMDB has no type for deleted scenes (they come as Clip or Featurette), and gag reels are often typed Featurette: the name says what it is
const DELETED = /\b(deleted|unused|alternate|alternative|extended)\s+(?:(?:and|&|\+|\/|or|extended|alternate|deleted|opening|ending|bonus)\s+)*(scenes?|endings?|openings?|takes?)\b|\bdeleted\s+(clips?|footage|moments?|sequences?|songs?)\b|\bsc[eè]nes?\s+(coup[eé]e|supprim[eé]e|in[eé]dite)s?\b|\bescenas?\s+(eliminada|borrada)s?\b|\bcenas?\s+(deletada|exclu[ií]da)s?\b|\bgel[oö]schte\s+szenen?\b|\bscen[ae]\s+(eliminat|tagliat)[ae]\b/i;
const BLOOPERS = /\bbloopers?\b|\bgag[\s-]?reel\b|\bouttakes?\b/i;

/** what a video is: TMDB's own type, except a clip or featurette whose name says deleted scene or bloopers */
export function videoType(type: string | undefined, name: string): TitleVideo['type'] | undefined {
  if (!VIDEO_TYPES.has(type ?? '')) return undefined;
  if (type !== 'Trailer' && type !== 'Teaser') {
    if (DELETED.test(name)) return 'Deleted Scene';
    if (BLOOPERS.test(name)) return 'Bloopers';
  }
  return type as TitleVideo['type'];
}

/** each video once, in shelf order; each shelf has its own limit, so a show with many trailers still lists its extras */
function shelfOrder(list: TitleVideo[]): TitleVideo[] {
  const seen = new Set<string>();
  const once = list.filter((v) => !seen.has(v.key) && !!seen.add(v.key)).sort((a, b) => VIDEO_RANK[a.type] - VIDEO_RANK[b.type]);
  return [...once.filter((v) => !isExtra(v.type)).slice(0, SHELF_MAX), ...once.filter((v) => isExtra(v.type)).slice(0, SHELF_MAX)];
}

/** every YouTube video TMDB lists for the title (other trailers, teasers, clips, deleted scenes, featurettes, behind the scenes…), except
 *  the trailer the Trailer button / preview already plays (`skipKey`). An extra stays listed even when the button had nothing else to play. */
export function extraVideos(d: DetailLike, skipKey?: string): TitleVideo[] {
  const out: TitleVideo[] = [];
  for (const v of d.relatedVideos ?? []) {
    if (v.site !== 'YouTube' || !v.key || !/^[A-Za-z0-9_-]{11}$/.test(v.key) || !v.name) continue;
    const type = videoType(v.type, v.name);
    if (!type || (v.key === skipKey && !isExtra(type))) continue;
    out.push({ key: v.key, name: v.name.slice(0, 120), type });
  }
  return shelfOrder(out);
}

/** a show's videos with the ones TMDB files under its seasons (its own list leaves those out), each saying its season */
export function withSeasonVideos(videos: TitleVideo[], seasons: { season: number; videos: NonNullable<DetailLike['relatedVideos']> }[], skipKey?: string): TitleVideo[] {
  const more = [...seasons].sort((a, b) => a.season - b.season).flatMap((x) => extraVideos({ relatedVideos: x.videos }, skipKey).map((v) => ({ ...v, season: x.season })));
  return shelfOrder([...videos, ...more]);
}

/** the title page's two shelves */
export function videoShelves(videos: TitleVideo[] | undefined): { clips: TitleVideo[]; extras: TitleVideo[] } {
  return { clips: (videos ?? []).filter((v) => !isExtra(v.type)), extras: (videos ?? []).filter((v) => isExtra(v.type)) };
}

/** "$160M", "$1.2B" */
export function money(n: number): string {
  if (n >= 1e9) return `$${Math.round(n / 1e8) / 10}B`;
  if (n >= 1e6) return `$${Math.round(n / 1e5) / 10}M`.replace('.0M', 'M');
  return `$${Math.round(n / 1e3)}K`;
}

const daysUntil = (day: string, now: Date) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${dayKey(now)}T00:00:00Z`)) / 86_400_000);

/**
 * The one line under a title's name about what is coming: a show's next episode ("Next episode · S2 E4 · Fri, Nov 7"),
 * a movie not out yet ("In theaters Nov 21", "Streaming from Dec 12"), or a show that has ended. undefined = nothing to say.
 */
export function comingLine(kind: 'movie' | 'show', f: TitleFacts | undefined, now: Date = new Date()): string | undefined {
  if (!f) return undefined;
  const today = dayKey(now);
  if (kind === 'show') {
    const n = f.nextEpisode;
    if (n && n.airDate >= today) {
      const d = daysUntil(n.airDate, now);
      const wd = new Date(`${n.airDate}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
      return `Next episode · S${n.season} E${n.number} · ${d === 0 ? 'today' : `${wd}, ${prettyDay(n.airDate, now)}`}`;
    }
    if (f.status === 'Ended' && f.lastAired) return `Ended ${prettyDay(f.lastAired, now)}`;
    if (f.status === 'Canceled') return f.lastAired ? `Canceled · last episode ${prettyDay(f.lastAired, now)}` : 'Canceled';
    return undefined;
  }
  const r = f.releases;
  if (r?.theatrical && r.theatrical > today) return `In theaters ${prettyDay(r.theatrical, now)}`;
  if (r?.digital && r.digital > today) return `Streaming from ${prettyDay(r.digital, now)}`;
  if (r?.physical && r.physical > today && !r.theatrical) return `On disc ${prettyDay(r.physical, now)}`;
  return undefined;
}

const isoDay = (s: unknown): string | undefined => (isDate(s) ? s.slice(0, 10) : undefined);

/** a person's TMDB facts, validated (dates, https links, imdb `nm…`); undefined fields are left out */
export function personFacts(p: { birthday?: string; deathday?: string | null; placeOfBirth?: string; alsoKnownAs?: string[]; imdbId?: string; homepage?: string }) {
  const out: { birthday?: string; deathday?: string; placeOfBirth?: string; alsoKnownAs?: string[]; imdbId?: string; homepage?: string } = {};
  const b = isoDay(p.birthday);
  if (b) out.birthday = b;
  const d = isoDay(p.deathday);
  if (d) out.deathday = d;
  if (p.placeOfBirth?.trim()) out.placeOfBirth = p.placeOfBirth.trim();
  const aka = (p.alsoKnownAs ?? []).filter((n) => n && n.trim()).slice(0, 4);
  if (aka.length) out.alsoKnownAs = aka;
  if (/^nm\d+$/.test(p.imdbId ?? '')) out.imdbId = p.imdbId;
  if (/^https?:\/\//.test(p.homepage ?? '')) out.homepage = p.homepage;
  return out;
}

/** "Born Jan 5, 1970 · age 56 · Lyon, France" or "Born Jan 5, 1950 · died Mar 2, 2020 (age 70)" */
export function lifeLine(p: { birthday?: string; deathday?: string; placeOfBirth?: string }, now: Date = new Date()): string | undefined {
  if (!p.birthday) return p.placeOfBirth ? `Born in ${p.placeOfBirth}` : undefined;
  const [by, bm, bd] = p.birthday.split('-').map(Number) as [number, number, number];
  const end = p.deathday ? p.deathday.split('-').map(Number) as [number, number, number] : [now.getFullYear(), now.getMonth() + 1, now.getDate()] as [number, number, number];
  let age = end[0] - by;
  if (end[1] < bm || (end[1] === bm && end[2] < bd)) age--;
  const fmt = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
  const parts = [`Born ${fmt(p.birthday)}`];
  if (p.deathday) parts.push(`died ${fmt(p.deathday)} (age ${age})`);
  else if (age >= 0 && age < 125) parts.push(`age ${age}`);
  if (p.placeOfBirth) parts.push(p.placeOfBirth);
  return parts.join(' · ');
}

/** "Coming Nov 7" for a title not out yet (a date strictly after today); undefined once it is out or the date is malformed */
export function soonLabel(releaseDate: string | undefined, now: Date = new Date()): string | undefined {
  if (!isDate(releaseDate)) return undefined;
  const day = releaseDate.slice(0, 10);
  return daysUntil(day, now) > 0 ? `Coming ${prettyDay(day, now)}` : undefined;
}

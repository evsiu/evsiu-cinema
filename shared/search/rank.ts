// Ranking + grouping of search candidates into Top hit / People / Movies / Shows / Genres.
import { GENRES } from '../genres';
import { applyFilters } from '../filters';
import type { Genre, Person, SearchHit, SearchResults, TitleSummary } from '../types';
import { fuzzyScore } from './fuzzy';
import { describeQuery, toBrowseFilters, type ParsedQuery } from './parse';

export interface RankInput {
  query: string;
  parsed: ParsedQuery;
  titles: TitleSummary[];
  people: Person[];
  /** titles from the matched person's filmography (NL "with X"/"directed by X") */
  personTitles?: TitleSummary[];
  corrected?: string;
}

export function titleScore(q: string, t: TitleSummary): number {
  const m = fuzzyScore(q, t.title);
  if (m === 0) return 0;
  const pop = Math.min(1, Math.log10(1 + (t.popularity ?? 0)) / 3); // 0..1
  const ready = t.availability.state === 'ready' ? 0.03 : 0;
  return m * 0.85 + pop * 0.12 + ready;
}

export function personScore(q: string, p: Person): number {
  const m = fuzzyScore(q, p.name);
  return m === 0 ? 0 : m * 0.9 + Math.min(0.1, p.credits.length * 0.01);
}

export function genreMatches(q: string): Genre[] {
  const out: Genre[] = [];
  for (const g of GENRES) {
    const s = Math.max(fuzzyScore(q, g.name), ...g.synonyms.map((x) => fuzzyScore(q, x)));
    if (s >= 0.8) out.push({ id: g.id, name: g.name, seed: g.seed, tmdbMovieId: g.tmdbMovieId, tmdbTvId: g.tmdbTvId });
  }
  return out;
}

function dedupe(ts: TitleSummary[]): TitleSummary[] {
  const seen = new Set<string>();
  return ts.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
}

export function rankAndGroup(input: RankInput): SearchResults {
  const { parsed } = input;
  const q = parsed.isNatural ? parsed.text : input.corrected ?? input.query;
  const filters = toBrowseFilters(parsed);

  // 1) plain text matches
  const scoredTitles = q
    ? input.titles.map((t) => ({ t, s: titleScore(q, t) })).filter((x) => x.s > 0.45).sort((a, b) => b.s - a.s)
    : [];
  const scoredPeople = q
    ? input.people.map((p) => ({ p, s: personScore(q, p) })).filter((x) => x.s > 0.5).sort((a, b) => b.s - a.s)
    : [];

  // 2) natural-language filter results
  let nlTitles: TitleSummary[] = [];
  let people = scoredPeople.map((x) => x.p);
  if (parsed.person) {
    const who = input.people
      .map((p) => ({ p, s: fuzzyScore(parsed.person!, p.name) }))
      .filter((x) => x.s >= 0.7)
      .sort((a, b) => b.s - a.s)[0]?.p;
    if (who) {
      people = [who, ...people.filter((p) => p.id !== who.id)];
      const fromCredits = who.credits
        .filter((c) => (parsed.personRole === 'director' ? c.department === 'Directing' : parsed.personRole === 'cast' ? c.department === 'Acting' : true))
        .map((c) => c.title);
      nlTitles = applyFilters(dedupe([...(input.personTitles ?? []), ...fromCredits]), { ...filters, sort: filters.sort });
    }
  } else if (parsed.isNatural) {
    const base = q ? scoredTitles.map((x) => x.t) : input.titles;
    let filtered = base;
    for (const g of parsed.genres.slice(1)) filtered = applyFilters(filtered, { genre: g });
    nlTitles = applyFilters(filtered, filters);
    if (parsed.year) nlTitles = nlTitles.filter((t) => t.year === parsed.year);
    if (parsed.yearFrom) nlTitles = nlTitles.filter((t) => t.year >= parsed.yearFrom!);
    if (parsed.yearTo) nlTitles = nlTitles.filter((t) => t.year < parsed.yearTo!);
  }

  const textTitles = scoredTitles.map((x) => x.t);
  const titles = parsed.isNatural ? dedupe(nlTitles) : textTitles;
  const movies = titles.filter((t) => t.kind === 'movie');
  const shows = titles.filter((t) => t.kind === 'show');
  const genres = parsed.isNatural
    ? parsed.genres.map((id) => GENRES.find((g) => g.id === id)!).filter(Boolean).map(({ synonyms: _s, ...g }) => g)
    : genreMatches(input.query);

  // 3) top hit: the strongest exact-ish match across groups
  let top: SearchHit | undefined;
  const bestT = scoredTitles[0];
  const bestP = scoredPeople[0];
  if (parsed.person && people[0]) top = { type: 'person', person: people[0] };
  else if (bestP && (!bestT || bestP.s >= bestT.s) && bestP.s >= 0.75) top = { type: 'person', person: bestP.p };
  else if (bestT && bestT.s >= 0.6 && (!parsed.isNatural || titles.includes(bestT.t))) top = { type: 'title', title: bestT.t };
  else if (titles[0] && parsed.isNatural) top = { type: 'title', title: titles[0] };
  else if (genres[0]) top = { type: 'genre', genre: genres[0] };

  // the top hit is not repeated in its group
  const strip = <T extends { id: string }>(arr: T[], id?: string) => (id ? arr.filter((x) => x.id !== id) : arr);
  return {
    query: input.query,
    interpretation: parsed.isNatural ? describeQuery(parsed) : undefined,
    corrected: input.corrected,
    top,
    people: strip(people, top?.type === 'person' ? top.person.id : undefined).slice(0, 12),
    movies: strip(movies, top?.type === 'title' ? top.title.id : undefined).slice(0, 40),
    shows: strip(shows, top?.type === 'title' ? top.title.id : undefined).slice(0, 40),
    genres,
  };
}

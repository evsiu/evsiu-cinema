// The award collections (Best Picture winners, Palme d'Or winners) come from Wikidata, not from a hand list: every film with a TMDB movie id
// (P4947) that holds the award (P166), newest ceremony first. A new winner joins its collection the week Wikidata records it.
import type { AwardId, TitleRef } from '../../../shared/catalog/collections';
import saved from './awards.json';
import { WikidataList, type SparqlAnswer } from './wikidata-list';

export interface AwardFilm {
  award: AwardId;
  tmdb: number;
  title: string;
  /** release year */
  year: number;
  /** the ceremony's day where Wikidata has it, else the release day */
  won: string;
}

const AWARD_ITEMS: Record<AwardId, string> = { 'best-picture': 'Q102427', 'palme-dor': 'Q179808' };

export const AWARDS_SPARQL = `SELECT ?award ?item ?itemLabel ?tmdb (MIN(?d) AS ?won) (MIN(?r) AS ?released) WHERE {
  VALUES ?award { ${Object.values(AWARD_ITEMS).map((q) => `wd:${q}`).join(' ')} }
  ?item p:P166 ?st ; wdt:P4947 ?tmdb .
  ?st ps:P166 ?award ; wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank)
  OPTIONAL { ?st pq:P585 ?d . }
  OPTIONAL { ?item wdt:P577 ?r . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
}
GROUP BY ?award ?item ?itemLabel ?tmdb`;

/** the query's answer, newest winner first; a row without a TMDB id or a release date is left out (never guessed) */
export function parseAwards(json: SparqlAnswer): AwardFilm[] {
  const out = new Map<string, AwardFilm>();
  for (const b of json.results?.bindings ?? []) {
    const award = (Object.keys(AWARD_ITEMS) as AwardId[]).find((k) => b.award?.value.endsWith(`/${AWARD_ITEMS[k]}`));
    const tmdb = Number(b.tmdb?.value);
    const released = (b.released?.value ?? '').slice(0, 10);
    if (!award || !Number.isInteger(tmdb) || tmdb <= 0 || !/^\d{4}-/.test(released)) continue;
    // a ceremony comes after the premiere: a bare year ("2023-01-01") that does not is read as the release day
    const day = (b.won?.value ?? '').slice(0, 10);
    out.set(`${award}:${tmdb}`, { award, tmdb, title: b.itemLabel?.value ?? '', year: Number(released.slice(0, 4)), won: day > released ? day : released });
  }
  return [...out.values()].sort((a, b) => (a.won < b.won ? 1 : a.won > b.won ? -1 : a.tmdb - b.tmdb));
}

export class Awards {
  private films: WikidataList<AwardFilm>;
  constructor(cacheDir: string | null, fetchImpl?: typeof fetch, now?: () => number) {
    this.films = new WikidataList({ file: 'awards-v1.json', query: AWARDS_SPARQL, parse: parseAwards, saved: saved as AwardFilm[], keep: 0.95 }, cacheDir, fetchImpl, now);
  }
  winners(award: AwardId): TitleRef[] {
    return this.films.items().filter((f) => f.award === award).map((f) => ['m', f.title, f.year, f.tmdb] as const);
  }
  refresh(): Promise<void> {
    return this.films.refresh();
  }
}

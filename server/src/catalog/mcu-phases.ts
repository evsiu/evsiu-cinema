// Marvel tile phase rows (Edison, 15 Dec 2026: "marvel can also be sorted by sagas"). Which MCU film is in which phase comes from Wikidata,
// not from a hand list: every film with a TMDB movie id (P4947) that Wikidata links to a phase of the Marvel Cinematic Universe (Q642878),
// with the phase's number worked out from the sagas' own ordered parts. Read weekly (wikidata-list.ts); mcu-phases.json is the copy saved
// with the app (15 Dec 2026).
// Films only: Wikidata's series data has gaps and series span phases season by season, so they are left out (they have their own rows).
import saved from './mcu-phases.json';
import { WikidataList, type SparqlAnswer } from './wikidata-list';

export interface PhaseFilm {
  tmdb: number;
  title: string;
  phase: number;
  saga: string;
}

export const PHASE_NAMES = ['', 'Phase One', 'Phase Two', 'Phase Three', 'Phase Four', 'Phase Five', 'Phase Six', 'Phase Seven', 'Phase Eight'] as const;

/** the query (tested 15 Dec 2026 on query.wikidata.org: 56 rows, phases 1-6, Thunderbolts* in 5, The Fantastic Four: First Steps in 6) */
export const MCU_PHASES_SPARQL = `SELECT ?item ?itemLabel ?tmdbMovie ?phaseOrdinal ?sagaLabel WHERE {
  {
    SELECT ?item ?phase ?saga ?inSaga (GROUP_CONCAT(DISTINCT ?m; separator="|") AS ?tmdbMovie) WHERE {
      ?saga wdt:P361 wd:Q642878 ; wdt:P31 wd:Q24856, wd:Q431289 ; p:P527 ?part .
      ?part ps:P527 ?phase ; pq:P1545 ?inSaga .
      ?phase wdt:P361 wd:Q642878 ; wdt:P31 wd:Q24856, wd:Q431289 .
      { ?item p:P179 ?st . ?st ps:P179 ?phase . }
      UNION { ?item p:P361 ?st . ?st ps:P361 ?phase . }
      UNION { ?phase p:P527 ?st . ?st ps:P527 ?item . }
      ?st wikibase:rank ?rank . FILTER(?rank != wikibase:DeprecatedRank)
      FILTER(?item != ?saga)
      FILTER NOT EXISTS { ?item wdt:P31 wd:Q914242 }
      ?item wdt:P4947 ?m .
    } GROUP BY ?item ?phase ?saga ?inSaga
  }
  OPTIONAL {
    SELECT ?saga (COUNT(DISTINCT ?q) AS ?before) WHERE {
      ?saga wdt:P361 wd:Q642878 ; wdt:P155 ?prev .
      ?prev wdt:P361 wd:Q642878 ; wdt:P527 ?q .
    } GROUP BY ?saga
  }
  BIND(xsd:integer(?inSaga) + COALESCE(?before, 0) AS ?phaseOrdinal)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
}
ORDER BY ?phaseOrdinal ?item`;

/** the query's answer as films; a row without a number or a TMDB id is left out (never guessed) */
export function parsePhases(json: SparqlAnswer): PhaseFilm[] {
  const out: PhaseFilm[] = [];
  const seen = new Set<number>();
  for (const b of json.results?.bindings ?? []) {
    const phase = Number(b.phaseOrdinal?.value);
    if (!Number.isInteger(phase) || phase < 1 || phase >= PHASE_NAMES.length) continue;
    for (const id of (b.tmdbMovie?.value ?? '').split('|')) {
      const tmdb = Number(id);
      if (!Number.isInteger(tmdb) || tmdb <= 0 || seen.has(tmdb)) continue;
      seen.add(tmdb);
      out.push({ tmdb, title: b.itemLabel?.value ?? '', phase, saga: b.sagaLabel?.value ?? '' });
    }
  }
  return out;
}

export class McuPhases {
  private list: WikidataList<PhaseFilm>;
  constructor(cacheDir: string | null, fetchImpl?: typeof fetch, now?: () => number) {
    this.list = new WikidataList({ file: 'mcu-phases-v1.json', query: MCU_PHASES_SPARQL, parse: parsePhases, saved: saved as PhaseFilm[], keep: 0.8 }, cacheDir, fetchImpl, now);
  }
  /** the films by phase */
  films(): readonly PhaseFilm[] {
    return this.list.items();
  }
  refresh(): Promise<void> {
    return this.list.refresh();
  }
}

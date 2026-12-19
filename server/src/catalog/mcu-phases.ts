// Marvel tile phase rows (Edison, 15 Dec 2026: "marvel can also be sorted by sagas"). Which MCU film is in which phase comes from Wikidata,
// not from a hand list: every film with a TMDB movie id (P4947) that Wikidata links to a phase of the Marvel Cinematic Universe (Q642878),
// with the phase's number worked out from the sagas' own ordered parts. Read at most once a week; the copy saved with the app
// (mcu-phases.json, the same query's answer on 15 Dec 2026) answers while Wikidata's query service is down or throttling.
// Films only: Wikidata's series data has gaps and series span phases season by season, so they are left out (they have their own rows).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import saved from './mcu-phases.json';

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

type Binding = Record<string, { value: string } | undefined>;

/** the query's answer as films; a row without a number or a TMDB id is left out (never guessed) */
export function parsePhases(json: { results?: { bindings?: Binding[] } }): PhaseFilm[] {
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

const WEEK = 7 * 86_400_000;
const UA = 'evsiu-media/1.0 (self-hosted media server)';

export class McuPhases {
  private list: PhaseFilm[] = (saved as PhaseFilm[]).slice();
  private at = 0;
  private loading: Promise<void> | null = null;
  constructor(private cacheDir: string | null, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {
    const f = this.file();
    if (f && existsSync(f)) {
      try {
        const j = JSON.parse(readFileSync(f, 'utf8')) as { at: number; list: PhaseFilm[] };
        if (Array.isArray(j.list) && j.list.length >= 20) (this.list = j.list), (this.at = j.at);
      } catch {
        /* a broken copy: the saved one stands */
      }
    }
  }
  private file(): string | null {
    return this.cacheDir ? join(this.cacheDir, 'mcu-phases-v1.json') : null;
  }
  /** the films by phase; a refresh older than a week runs in the background (the current list answers meanwhile) */
  films(): PhaseFilm[] {
    if (this.now() - this.at > WEEK && !this.loading) this.loading = this.refresh().finally(() => (this.loading = null));
    return this.list;
  }
  async refresh(): Promise<void> {
    try {
      const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(MCU_PHASES_SPARQL)}`;
      const r = await this.fetchImpl(url, { headers: { accept: 'application/sparql-results+json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`Wikidata ${r.status}`);
      const list = parsePhases((await r.json()) as { results?: { bindings?: Binding[] } });
      // a thin answer (an outage page, a broken edit) never replaces a good list
      if (list.length < Math.max(20, Math.floor(this.list.length * 0.8))) throw new Error(`Wikidata answered ${list.length} films`);
      this.list = list;
      this.at = this.now();
      const f = this.file();
      if (f) writeFileSync(f, JSON.stringify({ at: this.at, list }));
    } catch {
      // keep the list we have; try again in an hour, not on every page view
      this.at = this.now() - WEEK + 3600_000;
    }
  }
}

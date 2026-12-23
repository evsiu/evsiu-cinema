// A list the app keeps from Wikidata instead of typing it by hand (the MCU's phases, award winners): one query read at most once a week.
// The copy saved with the app (the same query's answer, a JSON file beside it) answers until the first read, and whenever Wikidata's query
// service is down or throttling (it allows about one request a minute during an outage, so a list is one query, never one per part).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Binding = Record<string, { value: string } | undefined>;
export interface SparqlAnswer {
  results?: { bindings?: Binding[] };
}

export interface WikidataListSpec<T> {
  /** the file its last good answer is kept in, inside the cache folder */
  file: string;
  query: string;
  parse: (json: SparqlAnswer) => T[];
  saved: readonly T[];
  /** an answer must hold at least this share of the list it would replace (an outage page or a broken edit never does) */
  keep: number;
}

const WEEK = 7 * 86_400_000;
const UA = 'evsiu-media/1.0 (self-hosted media server)';

export class WikidataList<T> {
  private list: readonly T[];
  private at = 0;
  private loading: Promise<void> | null = null;
  constructor(private spec: WikidataListSpec<T>, private cacheDir: string | null, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {
    this.list = spec.saved;
    const f = this.path();
    if (f && existsSync(f)) {
      try {
        const j = JSON.parse(readFileSync(f, 'utf8')) as { at: number; list: T[] };
        if (Array.isArray(j.list) && j.list.length >= this.least()) (this.list = j.list), (this.at = j.at);
      } catch {
        /* a broken copy: the saved one stands */
      }
    }
  }
  private path(): string | null {
    return this.cacheDir ? join(this.cacheDir, this.spec.file) : null;
  }
  private least(): number {
    return Math.max(1, Math.floor(this.list.length * this.spec.keep));
  }
  /** the list now; a refresh older than a week runs in the background (the current list answers meanwhile) */
  items(): readonly T[] {
    if (this.now() - this.at > WEEK && !this.loading) this.loading = this.refresh().finally(() => (this.loading = null));
    return this.list;
  }
  async refresh(): Promise<void> {
    try {
      const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(this.spec.query)}`;
      const r = await this.fetchImpl(url, { headers: { accept: 'application/sparql-results+json', 'user-agent': UA }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error(`Wikidata ${r.status}`);
      const list = this.spec.parse((await r.json()) as SparqlAnswer);
      if (list.length < this.least()) throw new Error(`Wikidata answered ${list.length} rows`);
      this.list = list;
      this.at = this.now();
      const f = this.path();
      if (f) writeFileSync(f, JSON.stringify({ at: this.at, list }));
    } catch {
      // keep the list we have; try again in an hour, not on every page view
      this.at = this.now() - WEEK + 3600_000;
    }
  }
}

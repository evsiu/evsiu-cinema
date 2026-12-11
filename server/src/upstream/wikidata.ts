// Wikidata (free, no key): the films a studio RELEASED as well as made. TMDB credits production companies only, so A24's list there
// lacks Hereditary and Midsommar (A24 distributed them). Wikidata records "distributed by" (P750) and "production company" (P272)
// with each film's TMDB id (P4947 film, P4983 series), and how many Wikipedias cover it: the best-known first.
// Answers are kept a day, on disk too (a restart used to lose them and the first "a24" after a deploy timed out); a failure is null:
// the search reads it as a slow list and asks again, never as a studio with nothing.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

const UA = 'evsiu-media-search/1.0 (personal media server)';
const DAY = 86_400_000;

export interface StudioTitle {
  media: 'movie' | 'tv';
  tmdbId: number;
}

export class Wikidata {
  private cache = new Map<string, { at: number; v: StudioTitle[] }>();
  private failed = new Map<string, number>();
  private pending = new Map<string, Promise<StudioTitle[] | null>>();
  constructor(private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now, private file?: string) {
    if (file) {
      try {
        const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { at: number; v: StudioTitle[] }>;
        for (const [k, e] of Object.entries(j)) if (e && Array.isArray(e.v) && typeof e.at === 'number') this.cache.set(k, e);
      } catch { /* no saved answers yet */ }
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(Object.fromEntries(this.cache)));
      renameSync(`${this.file}.tmp`, this.file);
    } catch { /* a cache only */ }
  }

  // (a cold SPARQL query can take 5-10 s: the search stops waiting at 4.5 s, but the answer still lands here and is kept)
  private async json<T>(url: string, ms = 20_000): Promise<T> {
    const r = await this.fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json, application/json' }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`wikidata ${r.status}`);
    return (await r.json()) as T;
  }

  /** the item of the company called exactly `name` (a film / media / entertainment company, never a road called A24) */
  private async company(name: string): Promise<string | null> {
    const u = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&format=json&limit=7`;
    const j = await this.json<{ search?: { id: string; label?: string; description?: string }[] }>(u, 8000);
    const n = name.trim().toLowerCase();
    const hit = (j.search ?? []).find((x) => (x.label ?? '').trim().toLowerCase() === n && /\b(film|media|entertainment|studio|production|distribut|animation|pictures|television)/i.test(x.description ?? ''));
    return hit?.id ?? null;
  }

  /** a studio's films and series (made or released by it), best known first; [] when Wikidata does not know the name; null when it failed */
  async studioTitles(name: string): Promise<StudioTitle[] | null> {
    const key = name.trim().toLowerCase();
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < DAY) return hit.v;
    // a failure is asked again after a minute (an older answer still serves meanwhile); one question in flight per studio
    if (!hit && (this.failed.get(key) ?? 0) > this.now() - 60_000) return null;
    const running = this.pending.get(key);
    if (running) return running;
    const p = this.fetchTitles(name).then((v) => {
      if (v) {
        this.cache.set(key, { at: this.now(), v });
        if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
        this.failed.delete(key);
        this.save();
        return v;
      }
      this.failed.set(key, this.now());
      return hit?.v ?? null;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private async fetchTitles(name: string): Promise<StudioTitle[] | null> {
    const v: StudioTitle[] = [];
    try {
      const q = await this.company(name);
      if (q && /^Q\d+$/.test(q)) {
        const sparql = `SELECT ?m ?t (COUNT(?s) AS ?n) WHERE { { ?f wdt:P750 wd:${q} } UNION { ?f wdt:P272 wd:${q} } . { ?f wdt:P4947 ?m } UNION { ?f wdt:P4983 ?t } . OPTIONAL { ?s schema:about ?f } } GROUP BY ?m ?t ORDER BY DESC(?n) LIMIT 400`;
        const j = await this.json<{ results: { bindings: { m?: { value: string }; t?: { value: string } }[] } }>(`https://query.wikidata.org/sparql?query=${encodeURIComponent(sparql)}`);
        const seen = new Set<string>();
        for (const b of j.results.bindings) {
          const media = b.m ? 'movie' : 'tv';
          const id = Number((b.m ?? b.t)?.value);
          if (!Number.isFinite(id) || id <= 0 || seen.has(`${media}:${id}`)) continue;
          seen.add(`${media}:${id}`);
          v.push({ media, tmdbId: id });
        }
      }
    } catch {
      return null;
    }
    return v;
  }
}

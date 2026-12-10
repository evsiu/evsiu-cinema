// Wikidata (free, no key): the films a studio RELEASED as well as made. TMDB credits production companies only, so A24's list there
// lacks Hereditary and Midsommar (A24 distributed them). Wikidata records "distributed by" (P750) and "production company" (P272)
// with each film's TMDB id (P4947 film, P4983 series), and how many Wikipedias cover it: the best-known first.
// Answers are kept a day; a failure is an empty list (the TMDB lists still answer).

const UA = 'evsiu-media-search/1.0 (personal media server)';
const DAY = 86_400_000;

export interface StudioTitle {
  media: 'movie' | 'tv';
  tmdbId: number;
}

export class Wikidata {
  private cache = new Map<string, { at: number; v: StudioTitle[] }>();
  constructor(private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  private async json<T>(url: string): Promise<T> {
    const r = await this.fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json, application/json' }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`wikidata ${r.status}`);
    return (await r.json()) as T;
  }

  /** the item of the company called exactly `name` (a film / media / entertainment company, never a road called A24) */
  private async company(name: string): Promise<string | null> {
    const u = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&type=item&format=json&limit=7`;
    const j = await this.json<{ search?: { id: string; label?: string; description?: string }[] }>(u);
    const n = name.trim().toLowerCase();
    const hit = (j.search ?? []).find((x) => (x.label ?? '').trim().toLowerCase() === n && /\b(film|media|entertainment|studio|production|distribut|animation|pictures|television)/i.test(x.description ?? ''));
    return hit?.id ?? null;
  }

  /** a studio's films and series (made or released by it), best known first; [] when Wikidata does not know the name */
  async studioTitles(name: string): Promise<StudioTitle[]> {
    const key = name.trim().toLowerCase();
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < DAY) return hit.v;
    let v: StudioTitle[] = [];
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
      v = hit?.v ?? [];
      this.cache.set(key, { at: this.now() - DAY + 10 * 60_000, v }); // asked again in ten minutes
      return v;
    }
    this.cache.set(key, { at: this.now(), v });
    if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
    return v;
  }
}

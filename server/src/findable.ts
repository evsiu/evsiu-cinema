// Round 19 · "available" means FINDABLE, not "on the NAS". A title is shown on the streaming surfaces (Home, brand, service,
// collection and genre rows) when it is on the NAS or when an indexer can actually supply it — asked through Prowlarr's
// search (GET /api/v3 is Radarr's; Prowlarr is /api/v1/search?query=…&type=movie|tvsearch&categories=2000|5000).
// Results are cached (found: 24 h, nothing found: 3 h, indexers failing: not cached) and asked at most `concurrency` at a time.
// When Prowlarr isn't configured or can't be reached the answer is "unknown" and the title is shown (never hide on a failure).
import type { TitleSummary } from '../../shared/types';

export interface ProwlarrEndpoint {
  url: string;
  apiKey: string;
}
type Fetch = typeof fetch;
interface Hit {
  title?: string;
  indexer?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** does a release name belong to this title (and year, for films)? */
export function releaseMatches(release: string, title: string, year: number | undefined, kind: 'movie' | 'show'): boolean {
  const r = ` ${norm(release)} `;
  const t = norm(title);
  if (!t || !r.includes(` ${t} `)) return false;
  if (kind === 'movie' && year && !r.includes(` ${year} `) && !r.includes(` ${year - 1} `) && !r.includes(` ${year + 1} `)) return false;
  return true;
}

export class Findable {
  private cache = new Map<string, { at: number; ok: boolean }>();
  private inflight = new Map<string, Promise<boolean | undefined>>();
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(private cfg: ProwlarrEndpoint | undefined, private fetchImpl: Fetch = fetch, private concurrency = 4, private now: () => number = Date.now) {}

  get enabled(): boolean {
    return !!this.cfg;
  }

  private async slot<T>(f: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await f();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** true: an indexer has it · false: none does · undefined: could not ask */
  async check(t: Pick<TitleSummary, 'kind' | 'title' | 'year' | 'tmdbId'>): Promise<boolean | undefined> {
    if (!this.cfg) return undefined;
    const key = `${t.kind}:${t.tmdbId ?? t.title}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < (hit.ok ? 86_400_000 : 10_800_000)) return hit.ok;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.slot(async () => {
      const qs = new URLSearchParams({ query: t.kind === 'movie' && t.year ? `${t.title} ${t.year}` : t.title, type: t.kind === 'movie' ? 'movie' : 'tvsearch', categories: t.kind === 'movie' ? '2000' : '5000', limit: '60' });
      const r = await this.fetchImpl(`${this.cfg!.url}/api/v1/search?${qs}`, { headers: { 'X-Api-Key': this.cfg!.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`prowlarr ${r.status}`);
      const hits = (await r.json()) as Hit[];
      const ok = Array.isArray(hits) && hits.some((h) => !!h.title && releaseMatches(h.title, t.title, t.year, t.kind));
      this.cache.set(key, { at: this.now(), ok });
      if (this.cache.size > 5000) this.cache.delete(this.cache.keys().next().value as string);
      return ok as boolean | undefined;
    })
      .catch(() => undefined)
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /**
   * The titles of `list` to show: on the NAS (ready / partial), found by an indexer, or unknown (Prowlarr off / failing /
   * not answered within `budgetMs` — those finish in the background and are in the cache next time).
   */
  async filter(list: TitleSummary[], budgetMs = 4000, hideUnanswered = true): Promise<Set<string>> {
    const keep = new Set<string>();
    const ask: TitleSummary[] = [];
    for (const t of list) {
      if (t.availability.state === 'ready' || t.availability.state === 'partial') keep.add(t.id);
      else if (!this.cfg) keep.add(t.id);
      else ask.push(t);
    }
    if (!ask.length) return keep;
    const answers = new Map<string, boolean | undefined>();
    const all = Promise.all(ask.map(async (t) => answers.set(t.id, await this.check(t))));
    await Promise.race([all, new Promise((r) => setTimeout(r, budgetMs))]);
    for (const t of ask) {
      if (!answers.has(t.id)) {
        if (!hideUnanswered) keep.add(t.id);
      } else if (answers.get(t.id) !== false) keep.add(t.id); // true, or undefined (could not ask)
    }
    return keep;
  }
}

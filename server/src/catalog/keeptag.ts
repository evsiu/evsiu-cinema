// Keep-while-watching for Maintainerr: the BFF tags every protected title (shared/protect.ts, computed from all
// profiles' progress ledgers) in Radarr / Sonarr with one tag ("evsiu-keep" by default) and removes it when the title
// stops being protected. A Maintainerr rule then excludes anything carrying the tag (MAINTAINERR.md has the rule set).
// Endpoints (contracts/radarr-openapi.json, contracts/sonarr-openapi.json; tests/contract/round5.test.ts):
//   GET/POST /api/v3/tag · GET /api/v3/movie · PUT /api/v3/movie/editor · GET /api/v3/series · PUT /api/v3/series/editor
import type { ProtectedTitle } from '../../../shared/protect';
import type { Config } from '../config';

interface ArrTag {
  id: number;
  label: string;
}
interface ArrMovie {
  id: number;
  tmdbId?: number;
  title?: string;
  tags?: number[];
}
interface ArrSeries {
  id: number;
  tvdbId?: number;
  tmdbId?: number;
  title?: string;
  tags?: number[];
}

export interface KeepSyncResult {
  radarr?: { tag: number; added: number; removed: number; protected: number };
  sonarr?: { tag: number; added: number; removed: number; protected: number };
  at: string;
  error?: string;
}

export class KeepTagSync {
  last: KeepSyncResult | null = null;
  constructor(private cfg: Config['keepTag'], private fetchImpl: typeof fetch = fetch) {}

  get enabled(): boolean {
    return !!(this.cfg.radarr || this.cfg.sonarr);
  }

  private async call<T>(arr: { url: string; apiKey: string }, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${arr.url}${path}`, { method, headers: { 'X-Api-Key': arr.apiKey, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
    const t = await res.text();
    return (t ? JSON.parse(t) : undefined) as T;
  }

  private async tagId(arr: { url: string; apiKey: string }): Promise<number> {
    const tags = await this.call<ArrTag[]>(arr, 'GET', '/api/v3/tag');
    const hit = tags.find((t) => t.label.toLowerCase() === this.cfg.label.toLowerCase());
    if (hit) return hit.id;
    return (await this.call<ArrTag>(arr, 'POST', '/api/v3/tag', { label: this.cfg.label })).id;
  }

  async sync(list: ProtectedTitle[]): Promise<KeepSyncResult> {
    const out: KeepSyncResult = { at: new Date().toISOString() };
    try {
      if (this.cfg.radarr) {
        const arr = this.cfg.radarr;
        const tag = await this.tagId(arr);
        const want = new Set(list.filter((p) => p.kind === 'movie' && p.db === 'tmdb').map((p) => p.id));
        const movies = await this.call<ArrMovie[]>(arr, 'GET', '/api/v3/movie');
        const add = movies.filter((m) => m.tmdbId && want.has(m.tmdbId) && !(m.tags ?? []).includes(tag)).map((m) => m.id);
        const remove = movies.filter((m) => (m.tags ?? []).includes(tag) && !(m.tmdbId && want.has(m.tmdbId))).map((m) => m.id);
        if (add.length) await this.call(arr, 'PUT', '/api/v3/movie/editor', { movieIds: add, tags: [tag], applyTags: 'add' });
        if (remove.length) await this.call(arr, 'PUT', '/api/v3/movie/editor', { movieIds: remove, tags: [tag], applyTags: 'remove' });
        out.radarr = { tag, added: add.length, removed: remove.length, protected: want.size };
      }
      if (this.cfg.sonarr) {
        const arr = this.cfg.sonarr;
        const tag = await this.tagId(arr);
        const series = list.filter((p) => p.kind === 'series');
        const tmdb = new Set(series.filter((p) => p.db === 'tmdb').map((p) => p.id));
        const tvdb = new Set(series.filter((p) => p.db === 'tvdb').map((p) => p.id));
        const all = await this.call<ArrSeries[]>(arr, 'GET', '/api/v3/series');
        const wanted = (s: ArrSeries) => (!!s.tmdbId && tmdb.has(s.tmdbId)) || (!!s.tvdbId && tvdb.has(s.tvdbId));
        const add = all.filter((s) => wanted(s) && !(s.tags ?? []).includes(tag)).map((s) => s.id);
        const remove = all.filter((s) => (s.tags ?? []).includes(tag) && !wanted(s)).map((s) => s.id);
        if (add.length) await this.call(arr, 'PUT', '/api/v3/series/editor', { seriesIds: add, tags: [tag], applyTags: 'add' });
        if (remove.length) await this.call(arr, 'PUT', '/api/v3/series/editor', { seriesIds: remove, tags: [tag], applyTags: 'remove' });
        out.sonarr = { tag, added: add.length, removed: remove.length, protected: series.length };
      }
    } catch (e) {
      out.error = (e as Error).message;
    }
    this.last = out;
    return out;
  }
}

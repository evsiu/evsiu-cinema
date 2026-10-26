// Profile avatar pictures (round 20): a title's TMDB poster. Only the poster *path* is kept (kv_cache, ~60 bytes per avatar);
// the picture itself is fetched on demand through the signed /api/img proxy and cached by the browser — nothing sits on the NAS.
import type { StateDb } from './state';

const NS = 'avatar-art';
const NONE = '-';
const TTL_HIT = 30 * 86_400_000;
const TTL_MISS = 6 * 3_600_000;

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^(the|and|part)$/.test(w));

/** a TMDB title plausibly is the catalog's label (guards against a wrong id in the catalog) */
export function titleMatches(label: string, ...titles: (string | undefined)[]): boolean {
  const lw = words(label);
  if (!lw.length) return true;
  const hay = new Set(titles.flatMap((t) => words(t ?? '')));
  return lw.some((w) => hay.has(w)) || titles.some((t) => (t ?? '').toLowerCase().includes(label.toLowerCase()));
}

type TmdbItem = { poster_path?: string | null; title?: string; name?: string; original_title?: string; original_name?: string };

export class AvatarArt {
  private mem = new Map<string, { path: string | null; at: number }>();
  private inflight = new Map<string, Promise<string | null>>();

  constructor(private state: StateDb, private token: string | undefined, private base = 'https://api.themoviedb.org/3', private fetchImpl: typeof fetch = fetch) {
    for (const r of state.kvAll(NS)) this.mem.set(r.key, { path: r.value === NONE ? null : r.value, at: r.at });
  }

  get enabled(): boolean {
    return !!this.token;
  }

  /** the poster path of a catalog avatar (null: none / not configured) */
  async poster(kind: 'movie' | 'tv', id: number): Promise<string | null> {
    if (!this.token) return null;
    const key = `${kind}:${id}`;
    const hit = this.mem.get(key);
    if (hit && Date.now() - hit.at < (hit.path ? TTL_HIT : TTL_MISS)) return hit.path;
    let p = this.inflight.get(key);
    if (!p) {
      p = this.lookup(kind, id, key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async lookup(kind: 'movie' | 'tv', id: number, key: string): Promise<string | null> {
    try {
      const res = await this.fetchImpl(`${this.base}/${kind}/${id}`, { headers: this.headers(), signal: AbortSignal.timeout(6000) });
      if (res.status === 404) return this.remember(key, await this.search(kind, id));
      if (!res.ok) return this.mem.get(key)?.path ?? null;
      const j = (await res.json()) as TmdbItem;
      const path = this.posterOf(j);
      // a wrong id in the catalog (right number, different title) heals itself: the label is searched and the best matching hit used
      return this.remember(key, path && this.matches(kind, id, j) ? path : await this.search(kind, id));
    } catch {
      return this.mem.get(key)?.path ?? null;
    }
  }

  private headers() {
    return { authorization: `Bearer ${this.token}`, accept: 'application/json' };
  }
  private posterOf(j: TmdbItem): string | null {
    return j.poster_path && /^\/[A-Za-z0-9_-]+\.(jpg|png|webp)$/.test(j.poster_path) ? j.poster_path : null;
  }
  private async search(kind: 'movie' | 'tv', id: number): Promise<string | null> {
    const label = this.labels(kind, id)[0];
    if (!label) return null;
    try {
      const res = await this.fetchImpl(`${this.base}/search/${kind}?query=${encodeURIComponent(label)}`, { headers: this.headers(), signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;
      const hits = ((await res.json()) as { results?: TmdbItem[] }).results ?? [];
      for (const h of hits.slice(0, 5)) {
        const p = this.posterOf(h);
        if (p && titleMatches(label, h.title, h.name, h.original_title, h.original_name)) return p;
      }
    } catch {
      /* no healing this time */
    }
    return null;
  }

  private matches(kind: string, id: number, j: { title?: string; name?: string; original_title?: string; original_name?: string }): boolean {
    for (const l of this.labels(kind, id)) if (!titleMatches(l, j.title, j.name, j.original_title, j.original_name)) return false;
    return true;
  }
  private labels(kind: string, id: number): string[] {
    return CATALOG_LABELS.get(`${kind}:${id}`) ?? [];
  }

  private remember(key: string, path: string | null): string | null {
    this.mem.set(key, { path, at: Date.now() });
    this.state.kvPut(NS, key, path ?? NONE, Date.now());
    return path;
  }
}

import { AVATAR_CATALOG } from '../../shared/avatars';
const CATALOG_LABELS = new Map(AVATAR_CATALOG.map((e) => [`${e.kind}:${e.tmdb}`, [e.label]]));

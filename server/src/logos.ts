// Title logos ("wordmark" art: the Avatar: The Last Airbender lettering instead of the typed name).
//
// Source: TMDB /{movie|tv}/{id}/images (needs a free TMDB read-access token in TMDB_READ_TOKEN; Seerr does not pass logos
// through). Only the logo's FILE NAME (≈ 30 bytes) is remembered, in the state DB's kv_cache (30 days; "has none" 7 days),
// so nothing about a title sits on the NAS beyond that — the picture itself is fetched on demand through /api/img and
// kept only in the proxy's size-capped, least-recently-used image cache like every other artwork.
//
// Never on the request path: `peek()` answers from memory at once; a miss queues a background lookup (3 at a time,
// ~40/s ceiling) so the NEXT load of the page carries the logo. `warm()` lets the hero wait a moment for a first answer.
import type { StateDb } from './state';
import { tmdbImg } from './map';
import type { ImageRef } from '../../shared/types';

const NS = 'logo';
const TTL_HIT = 30 * 86_400_000;
const TTL_MISS = 7 * 86_400_000;
const NONE = '-';

export interface TmdbLogoEntry {
  file_path?: string;
  iso_639_1?: string | null;
  vote_average?: number;
  vote_count?: number;
  width?: number;
  height?: number;
}

/** English first (then language-less art), then the most-voted, then the widest; SVG only as a last resort. */
export function pickLogo(logos: TmdbLogoEntry[] | undefined, lang = 'en'): string | undefined {
  const ok = (logos ?? []).filter((l) => !!l.file_path && /^\/[A-Za-z0-9_-]+\.(png|jpg|webp|svg)$/.test(l.file_path));
  if (!ok.length) return undefined;
  const rank = (l: TmdbLogoEntry) => (l.iso_639_1 === lang ? 0 : l.iso_639_1 == null ? 1 : 2) * 1e9 + (l.file_path!.endsWith('.svg') ? 5e8 : 0) - (l.vote_count ?? 0) * 1e4 - (l.vote_average ?? 0) * 1e3 - (l.width ?? 0);
  const best = [...ok].sort((a, b) => rank(a) - rank(b))[0]!;
  // a title with art only in another language: fine for a wordmark only when it is language-less or English
  return best.iso_639_1 && best.iso_639_1 !== lang ? undefined : best.file_path;
}

export class TmdbLogos {
  private mem = new Map<string, { path: string | null; at: number }>();
  private queue: string[] = [];
  private queued = new Set<string>();
  private running = 0;
  private lastCall = 0;

  constructor(private state: StateDb, private token: string | undefined, private base = 'https://api.themoviedb.org/3', private fetchImpl: typeof fetch = fetch, private lang = 'en') {
    for (const r of state.kvAll(NS)) this.mem.set(r.key, { path: r.value === NONE ? null : r.value, at: r.at });
  }

  get enabled(): boolean {
    return !!this.token;
  }

  /** the logo we already know for a title id ("tmdb-movie-9479"), or undefined; a miss queues a lookup */
  peek(titleId: string): ImageRef | undefined {
    const m = /^tmdb-(movie|tv)-(\d+)$/.exec(titleId);
    if (!m || !this.token) return undefined;
    const hit = this.mem.get(`${m[1]}:${m[2]}`);
    const fresh = hit && Date.now() - hit.at < (hit.path ? TTL_HIT : TTL_MISS);
    if (!fresh) this.want(m[1] as 'movie' | 'tv', Number(m[2]));
    return hit?.path ? tmdbImg('w500', hit.path) : undefined;
  }

  want(kind: 'movie' | 'tv', id: number): void {
    const key = `${kind}:${id}`;
    if (!this.token || this.queued.has(key) || this.queue.length > 400) return;
    this.queued.add(key);
    this.queue.push(key);
    this.pump();
  }

  /** wait up to `ms` for the queued lookups of these titles (the hero's first view) */
  async warm(titleIds: string[], ms = 700): Promise<void> {
    if (!this.token) return;
    const keys = titleIds.map((t) => /^tmdb-(movie|tv)-(\d+)$/.exec(t)).filter((m): m is RegExpExecArray => !!m).map((m) => `${m[1]}:${m[2]}`);
    const pending = keys.filter((k) => !this.mem.has(k));
    if (!pending.length) return;
    for (const k of pending) this.want(k.split(':')[0] as 'movie' | 'tv', Number(k.split(':')[1]));
    const t0 = Date.now();
    while (Date.now() - t0 < ms && pending.some((k) => !this.mem.has(k))) await new Promise((r) => setTimeout(r, 40));
  }

  private pump(): void {
    while (this.running < 3 && this.queue.length) {
      const key = this.queue.shift()!;
      this.running++;
      void this.lookup(key).finally(() => {
        this.running--;
        this.queued.delete(key);
        this.pump();
      });
    }
  }

  private async lookup(key: string): Promise<void> {
    const wait = this.lastCall + 25 - Date.now();
    this.lastCall = Math.max(Date.now(), this.lastCall) + 25;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const [kind, id] = key.split(':');
    try {
      const res = await this.fetchImpl(`${this.base}/${kind}/${id}/images?include_image_language=${this.lang},null`, {
        headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (res.status === 404) return this.remember(key, null);
      if (!res.ok) return; // 401 / 429 / 5xx: try again next time the title shows
      const j = (await res.json()) as { logos?: TmdbLogoEntry[] };
      this.remember(key, pickLogo(j.logos, this.lang) ?? null);
    } catch {
      /* offline / timeout: next time */
    }
  }

  private remember(key: string, path: string | null): void {
    const at = Date.now();
    this.mem.set(key, { path, at });
    try {
      this.state.kvPut(NS, key, path ?? NONE, at);
    } catch {
      /* the state db is best effort here */
    }
  }

  /** drop entries past their TTL (called nightly) */
  prune(): void {
    const now = Date.now();
    for (const [k, v] of this.mem) if (now - v.at > (v.path ? TTL_HIT : TTL_MISS)) this.mem.delete(k);
    this.state.kvPrune(NS, now - TTL_HIT);
  }
}

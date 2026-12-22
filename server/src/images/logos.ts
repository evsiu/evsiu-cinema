// Title logos ("wordmark" art: the Avatar: The Last Airbender lettering instead of the typed name).
//
// Source: TMDB /{movie|tv}/{id}/images (needs a free TMDB read-access token in TMDB_READ_TOKEN; Seerr does not pass logos
// through). Only the logo's FILE NAME (≈ 30 bytes) is remembered, in the state DB's kv_cache (30 days; "has none" 7 days),
// so nothing about a title sits on the NAS beyond that — the picture itself is fetched on demand through /api/img and
// kept only in the proxy's size-capped, least-recently-used image cache like every other artwork.
//
// Never on the request path: `peek()` answers from memory at once; a miss queues a background lookup (3 at a time,
// ~40/s ceiling) so the NEXT load of the page carries the logo. `warm()` lets the hero wait a moment for a first answer.
import type { StateDb } from '../state';
import { tmdbImg } from '../catalog/map';
import type { ImageRef } from '../../../shared/types';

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
export const LATIN_LANGS = new Set(['fr', 'es', 'de', 'it', 'pt', 'nl', 'sv', 'da', 'no', 'nb', 'fi', 'pl', 'tr', 'id', 'cs', 'ro', 'hu']);

/** Second chance for a title with no English / language-less art: the most-voted logo in a Latin-script language (its original lettering reads fine to an English viewer; never CJK / Arabic / Cyrillic). */
export function pickLatinLogo(logos: TmdbLogoEntry[] | undefined): string | undefined {
  const ok = (logos ?? []).filter((l) => !!l.file_path && PATH_OK.test(l.file_path) && !!l.iso_639_1 && LATIN_LANGS.has(l.iso_639_1));
  return [...ok].sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0) || (b.vote_average ?? 0) - (a.vote_average ?? 0) || (b.width ?? 0) - (a.width ?? 0))[0]?.file_path;
}

export function pickLogo(logos: TmdbLogoEntry[] | undefined, lang = 'en'): string | undefined {
  const ok = (logos ?? []).filter((l) => !!l.file_path && /^\/[A-Za-z0-9_-]+\.(png|jpg|webp|svg)$/.test(l.file_path));
  if (!ok.length) return undefined;
  const rank = (l: TmdbLogoEntry) => (l.iso_639_1 === lang ? 0 : l.iso_639_1 == null ? 1 : 2) * 1e9 + (l.file_path!.endsWith('.svg') ? 5e8 : 0) - (l.vote_count ?? 0) * 1e4 - (l.vote_average ?? 0) * 1e3 - (l.width ?? 0);
  const best = [...ok].sort((a, b) => rank(a) - rank(b))[0]!;
  // a title with art only in another language: fine for a wordmark only when it is language-less or English
  return best.iso_639_1 && best.iso_639_1 !== lang ? undefined : best.file_path;
}

/**
 * The page background of a title. TMDB lists every backdrop with its language, vote and size; the rules, the same for every title:
 *  - textless art only (iso_639_1 null): the title's own wordmark is drawn over it, so a poster-like image with lettering never wins;
 *    lettered art is a last resort (nothing textless on file), English before other languages;
 *  - a real widescreen frame (1.7–1.9 : 1) at least 1920 wide — a smaller or odd-shaped image is blurry or cropped on a TV;
 *  - then the best-liked: a Bayesian vote (a 10 from one vote does not beat an 8 from forty) plus a resolution bonus that stops at 2560 px
 *    (a 6000 px original is a slow download with nothing more to see).
 * Undefined when nothing qualifies: the title keeps TMDB's own default backdrop.
 */
export function pickBackdrop(list: TmdbLogoEntry[] | undefined, current?: string): string | undefined {
  const shape = (b: TmdbLogoEntry) => !!b.file_path && PATH_OK.test(b.file_path) && (b.height ?? 0) > 0 && (b.width! / b.height!) >= 1.7 && (b.width! / b.height!) <= 1.9;
  const entries = (list ?? []).filter(shape);
  const anyTextless = entries.some((b) => b.iso_639_1 == null && (b.width ?? 0) >= 1920);
  // the art already shown (TMDB's own default: its most-liked widescreen frame) stays when it is sharp on a big screen (QHD+) and has no lettering
  const cur = current ? entries.find((b) => b.file_path === current) : undefined;
  if (cur && (cur.width ?? 0) >= 2560 && (cur.iso_639_1 == null || !anyTextless)) return current;
  // otherwise the best-liked frame among the sharp textless ones (QHD+ if the title has any, else full HD), by a Bayesian vote so one
  // lone vote never wins; a lettered image costs more than any vote can win back
  let pool = entries.filter((b) => (b.width ?? 0) >= 2560 && b.iso_639_1 == null);
  if (!pool.length) pool = entries.filter((b) => (b.width ?? 0) >= 1920 && b.iso_639_1 == null);
  if (!pool.length) pool = entries.filter((b) => (b.width ?? 0) >= 1920).sort((x, y) => (x.iso_639_1 === 'en' ? 0 : 1) - (y.iso_639_1 === 'en' ? 0 : 1));
  if (!pool.length) return undefined;
  const score = (b: TmdbLogoEntry) => { const n = b.vote_count ?? 0; return (n * (b.vote_average ?? 0) + 3 * 5) / (n + 3) - (b.iso_639_1 == null ? 0 : b.iso_639_1 === 'en' ? 6 : 9); };
  const best = [...pool].sort((x, y) => score(y) - score(x) || (y.width ?? 0) - (x.width ?? 0))[0]!;
  return best.file_path;
}

const PATH_OK = /^\/[A-Za-z0-9_-]+\.(png|jpg|webp)$/;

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

  want(kind: 'movie' | 'tv', id: number, front = false): void {
    const key = `${kind}:${id}`;
    if (!this.token || this.queued.has(key) || this.queue.length > 400) return;
    this.queued.add(key);
    // wanted-right-now lookups (warm) go to the front, the background backfill waits behind them
    if (front) this.queue.unshift(key); else this.queue.push(key);
    this.pump();
  }

  /** wait up to `ms` for the queued lookups of these titles (the hero's first view) */
  async warm(titleIds: string[], ms = 700): Promise<void> {
    if (!this.token) return;
    const keys = titleIds.map((t) => /^tmdb-(movie|tv)-(\d+)$/.exec(t)).filter((m): m is RegExpExecArray => !!m).map((m) => `${m[1]}:${m[2]}`);
    this.loadBd();
    const pending = keys.filter((k) => !this.mem.has(k) || !this.bd.has(k));
    if (!pending.length) return;
    for (const k of pending) this.want(k.split(':')[0] as 'movie' | 'tv', Number(k.split(':')[1]), true);
    const t0 = Date.now();
    while (Date.now() - t0 < ms && pending.some((k) => !this.mem.has(k) || !this.bd.has(k))) await new Promise((r) => setTimeout(r, 40));
  }

  private pump(): void {
    while (this.running < 6 && this.queue.length) {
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
    // a hiccup (timeout, 429, 5xx) is retried twice with a pause before giving up until the title shows again: a logo that
    // "sometimes doesn't load" was one unlucky call that nothing repeated
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, attempt * 700));
      try {
        const res = await this.fetchImpl(`${this.base}/${kind}/${id}/images?include_image_language=${this.lang},null`, {
          headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' },
          signal: AbortSignal.timeout(6000),
        });
        if (res.status === 404) return this.remember(key, null);
        if (res.status === 429) {
          const ra = Number(res.headers.get('retry-after'));
          await new Promise((r) => setTimeout(r, Math.min(3000, (Number.isFinite(ra) && ra > 0 ? ra : 1) * 1000)));
          continue;
        }
        if (res.status === 401 || res.status === 403) return;   // a bad token: retrying cannot help
        if (!res.ok) continue;
        const j = (await res.json()) as { logos?: TmdbLogoEntry[]; backdrops?: TmdbLogoEntry[] };
        this.rememberBd(key, (j.backdrops ?? []).filter((b) => b.file_path && PATH_OK.test(b.file_path)).slice(0, 24).map((b) => ({ file_path: b.file_path, iso_639_1: b.iso_639_1 ?? null, vote_average: b.vote_average, vote_count: b.vote_count, width: b.width, height: b.height })));
        const first = pickLogo(j.logos, this.lang);
        if (first) return this.remember(key, first);
        // nothing in English: one more look at every language for a Latin-script wordmark
        try {
          const r2 = await this.fetchImpl(`${this.base}/${kind}/${id}/images`, { headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
          if (r2.ok) return this.remember(key, pickLatinLogo(((await r2.json()) as { logos?: TmdbLogoEntry[] }).logos) ?? null);
        } catch {
          /* keep the verdict: none */
        }
        return this.remember(key, null);
      } catch {
        /* offline / timeout: again */
      }
    }
  }

  /** look up every library title in the background (a few at a time) so its logo is known before anyone opens a row */
  backfill(keys: string[]): void {
    if (!this.token) return;
    const todo = keys.filter((k) => {
      const h = this.mem.get(k);
      return !h || Date.now() - h.at > (h.path ? TTL_HIT : TTL_MISS);
    });
    let i = 0;
    const feed = () => {
      if (i >= todo.length) return;
      if (this.queue.length < 40) for (let n = 0; n < 40 && i < todo.length; n++, i++) this.want(todo[i]!.split(':')[0] as 'movie' | 'tv', Number(todo[i]!.split(':')[1]));
      setTimeout(feed, 1500).unref?.();
    };
    feed();
  }

  // ---------- page backdrop (see pickBackdrop) ----------
  private bd = new Map<string, { list: TmdbLogoEntry[]; at: number }>();
  private rememberBd(key: string, list: TmdbLogoEntry[]): void {
    const at = Date.now();
    this.bd.set(key, { list, at });
    try { this.state.kvPut('bd2', key, JSON.stringify(list), at); } catch { /* best effort */ }
  }
  private loadBd(): void {
    if (this.bdLoaded) return;
    this.bdLoaded = true;
    try { for (const r of this.state.kvAll('bd2')) this.bd.set(r.key, { list: JSON.parse(r.value) as TmdbLogoEntry[], at: r.at }); } catch { /* none */ }
  }
  private bdLoaded = false;
  /** the chosen page backdrop of a title ("tmdb-movie-9479") when known, at full size; undefined = keep the default */
  peekBackdrop(titleId: string, current?: string, size: 'w1280' | 'original' = 'original', queue = true): ImageRef | undefined {
    this.loadBd();
    const m = /^tmdb-(movie|tv)-(\d+)$/.exec(titleId);
    const hit = m ? this.bd.get(`${m[1]}:${m[2]}`) : undefined;
    if (queue && m && !hit && this.token) this.want(m[1] as 'movie' | 'tv', Number(m[2]));
    const path = hit ? pickBackdrop(hit.list, current) : undefined;
    return path ? tmdbImg(size, path) : undefined;
  }
  /** look the title's artwork up now when its backdrop verdict is missing (the title page waits a moment for it) */
  async warmBackdrop(titleId: string, ms = 1500): Promise<void> {
    this.loadBd();
    const m = /^tmdb-(movie|tv)-(\d+)$/.exec(titleId);
    if (!m || !this.token) return;
    const key = `${m[1]}:${m[2]}`;
    const fresh = () => { const h = this.bd.get(key); return !!h && Date.now() - h.at < TTL_HIT; };
    if (fresh()) return;
    this.want(m[1] as 'movie' | 'tv', Number(m[2]), true);
    const t0 = Date.now();
    while (Date.now() - t0 < ms && !fresh()) await new Promise((r) => setTimeout(r, 40));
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
    // page-backdrop verdicts ('bd2') are looked up again after TTL_HIT anyway (warmBackdrop): they were never dropped, so every title ever
    // opened stayed in the DB and in memory (4,879 rows / 10 MB on 8 Dec)
    for (const [k, v] of this.bd) if (now - v.at > TTL_HIT) this.bd.delete(k);
    this.state.kvPrune('bd2', now - TTL_HIT);
  }

  // ---------- studio / network marks for the brand shelf ----------
  // A brand that carries no fixed logo file is looked up once by its TMDB company / network id; the answer must name the
  // house we asked for (a wrong id then shows the name in lettering, never another studio's mark). Kept 30 days (miss: 1 day).
  private brandMem = new Map<string, { path: string | null; at: number }>();

  brandLogo(kind: 'company' | 'network', id: number, _match?: string): string | undefined {
    const key = `${kind}:${id}`;
    const hit = this.brandMem.get(key) ?? this.loadBrand(key);
    return hit?.path ?? undefined;
  }

  /** what is known about a brand's mark: found, looked up and none on file (within its 1-day verdict), or not (yet) known */
  brandVerdict(kind: 'company' | 'network', id: number): 'logo' | 'none' | 'unknown' {
    if (!this.token) return 'none'; // nothing can be looked up: the lettering is final
    const key = `${kind}:${id}`;
    const hit = this.brandMem.get(key) ?? this.loadBrand(key);
    if (!hit) return 'unknown';
    if (hit.path) return 'logo';
    return Date.now() - hit.at > 86_400_000 ? 'unknown' : 'none';
  }

  private loadBrand(key: string): { path: string | null; at: number } | undefined {
    try {
      const row = this.state.kvAll('brandlogo').find((r) => r.key === key);
      if (!row) return undefined;
      const v = { path: row.value === NONE ? null : row.value, at: row.at };
      this.brandMem.set(key, v);
      return v;
    } catch {
      return undefined;
    }
  }

  /** resolve every missing brand logo (called when /api/brands is asked; 3 at a time, then the next request carries them) */
  async resolveBrands(list: { kind: 'company' | 'network'; id: number; match: string }[], ms = 1500): Promise<void> {
    if (!this.token) return;
    const todo = list.filter((b) => {
      const h = this.brandMem.get(`${b.kind}:${b.id}`) ?? this.loadBrand(`${b.kind}:${b.id}`);
      return !h || Date.now() - h.at > (h.path ? TTL_HIT : 86_400_000);
    });
    if (!todo.length) return;
    const work = (async () => {
      for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map((b) => this.lookupBrand(b)));
    })();
    await Promise.race([work, new Promise((r) => setTimeout(r, ms))]);
  }

  private async lookupBrand(b: { kind: 'company' | 'network'; id: number; match: string }): Promise<void> {
    const key = `${b.kind}:${b.id}`;
    try {
      const res = await this.fetchImpl(`${this.base}/${b.kind}/${b.id}`, { headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      if (res.status === 404) return this.rememberBrand(key, null);
      if (!res.ok) return;
      const j = (await res.json()) as { name?: string; logo_path?: string | null };
      const okName = !!j.name && j.name.toLowerCase().includes(b.match.toLowerCase());
      const okPath = !!j.logo_path && PATH_OK.test(j.logo_path);
      if (okName && okPath) return this.rememberBrand(key, j.logo_path!);
      // the id was wrong or has no logo on file: ask TMDB's company search for the house by name (never for a network: no such search)
      this.rememberBrand(key, b.kind === 'company' ? await this.searchCompanyLogo(b.match) : null);
    } catch {
      /* offline: next request */
    }
  }

  private async searchCompanyLogo(match: string): Promise<string | null> {
    try {
      const res = await this.fetchImpl(`${this.base}/search/company?query=${encodeURIComponent(match)}`, { headers: { authorization: `Bearer ${this.token}`, accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;
      const j = (await res.json()) as { results?: { name?: string; logo_path?: string | null }[] };
      const m = match.toLowerCase();
      const withLogo = (j.results ?? []).filter((r) => r.logo_path && PATH_OK.test(r.logo_path) && (r.name ?? '').toLowerCase().includes(m));
      // the house itself ("Neon"), not "Neon Park" / "Neon Productions": exact name first, then the shortest name containing the word
      const hit = withLogo.find((r) => r.name!.toLowerCase() === m) ?? withLogo.sort((a, c) => a.name!.length - c.name!.length)[0];
      return hit?.logo_path ?? null;
    } catch {
      return null;
    }
  }

  private rememberBrand(key: string, path: string | null): void {
    const at = Date.now();
    this.brandMem.set(key, { path, at });
    try {
      this.state.kvPut('brandlogo', key, path ?? NONE, at);
    } catch {
      /* best effort */
    }
  }
}

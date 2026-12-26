// Collections on the BFF: the Seerr-backed CollectionBackend (discover with the collection params, keyword / company
// ids resolved BY NAME through /search/keyword and /search/company, seed titles' TMDB collection or network read from
// their detail, curated titles matched by exact title + year), each lookup cached, and a per-row cache so Home's lazy
// collection rows are served warm. Every path and param is checked against contracts/seerr-api.yml by
// tests/contract/collections.test.ts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SwrCache } from '../../../shared/swr';
import { withTimeout } from '../speed';
import type { Candidate, MediaKind } from '../../../shared/catalog/merge';
import type { DiscoverQuery, PageRow } from '../../../shared/catalog/plan';
import { normName } from '../../../shared/catalog/services';
import { looseTitle, normTitle, sameTitle, titleQueries } from '../../../shared/catalog/netflix';
import type { AddedTile } from '../../../shared/catalog/tile-scout';
import { collectionById, dayKey, localDay, parseDateOverride, type Seed, type TitleRef } from '../../../shared/catalog/collections';
import { planCollection, type CollectionBackend, type SeedResult } from '../../../shared/catalog/collections-plan';
import type { Awards } from './awards';
import { BRANDS } from '../../../shared/catalog/brands';
import type { ImageRef, Row } from '../../../shared/types';
import { tmdbImg } from './map';
import { candidateFromSeerr, seerrDiscoverParams, tmdbCatalogParams, type MergedCatalog, type PlanBounds, type SeerrMedia } from './merged';
import type { TmdbClient } from '../upstream/tmdb';
import type { SeerrClient, SeerrMovieDetails, SeerrMovieResult, SeerrPage, SeerrResult, SeerrTvDetails } from '../upstream/seerr';

const COLLECTION_TTL = {
  discover: 6 * 3600_000,
  /** keyword / company / seed / title-match ids barely ever change */
  resolve: 30 * 24 * 3600_000,
  /** a built row (the page-level answer) */
  row: 30 * 60_000,
} as const;

/** Seerr discover params for a collection query (the merged catalog's params + studio / network / runtime / votes / language). */
export function collectionDiscoverParams(q: DiscoverQuery): Record<string, string | number> {
  const p = seerrDiscoverParams(q);
  if (!q.providers?.length) delete p.watchRegion;
  if (q.company !== undefined && q.kind === 'movie') p.studio = q.company;
  if (q.network !== undefined && q.kind === 'tv') p.network = q.network;
  // Seerr documents excludeKeywords as comma-separated
  if (q.excludeKeywords) p.excludeKeywords = q.excludeKeywords.split('|').join(',');
  if (q.runtimeGte !== undefined) p.withRuntimeGte = q.runtimeGte;
  if (q.runtimeLte !== undefined) p.withRuntimeLte = q.runtimeLte;
  if (q.voteAverageGte !== undefined) p.voteAverageGte = q.voteAverageGte;
  if (q.voteCountLte !== undefined) p.voteCountLte = q.voteCountLte;
  // Seerr passes `language` on as TMDB's with_original_language (its Discover "Original Language" filter); the
  // planner also checks every result's original language, so a Seerr that ignored it would only show fewer titles
  if (q.language) p.language = q.language;
  return p;
}

const isMedia = (r: SeerrResult): r is SeerrMedia => r.mediaType === 'movie' || r.mediaType === 'tv';
const yearOf = (r: SeerrMedia) => Number(((r.mediaType === 'tv' ? r.firstAirDate : r.releaseDate) ?? '').slice(0, 4)) || 0;
const titleOf = (r: SeerrMedia) => (r.mediaType === 'tv' ? r.name : r.title);

const origOf = (r: SeerrMedia) => (r.mediaType === 'tv' ? r.originalName : r.originalTitle);

/**
 * the search hit for a title + year: the same normalised title (or, for a film whose TMDB title is a regional one, its
 * original title), same media type, year within ±1 (TMDB dates vary by region). The nearest year wins; two hits in the
 * same year (a remake and its namesake released together) go to the better-known one, then the lower id, so the tile
 * never depends on the order the search happened to return.
 */
export function pickTitle(results: SeerrResult[], kind: MediaKind, title: string, year: number, o: { lenient?: boolean } = {}): SeerrMedia | null {
  const media = results.filter(isMedia).filter((r) => r.mediaType === kind && yearOf(r) > 0);
  const strict = (r: SeerrMedia) => sameTitle(titleOf(r) ?? '', title) || (!!origOf(r) && sameTitle(origOf(r)!, title));
  // an exact title match beats an original-title match at the same distance
  const exact = (r: SeerrMedia) => (sameTitle(titleOf(r) ?? '', title) ? 0 : 1);
  const rank = (hits: SeerrMedia[]) => hits.sort((a, b) => Math.abs(yearOf(a) - year) - Math.abs(yearOf(b) - year) || exact(a) - exact(b) || (b.popularity ?? 0) - (a.popularity ?? 0) || a.id - b.id)[0] ?? null;
  const near = (r: SeerrMedia, d: number) => Math.abs(yearOf(r) - year) <= d;
  const hit = rank(media.filter((r) => strict(r) && near(r, 1)));
  if (hit) return hit;
  // a regional / long TMDB title ("Lagaan: Once Upon a Time in India" for "Lagaan", "Ponniyin Selvan: I" for "Ponniyin Selvan: Part One"): same head, a different or
  // missing subtitle, same year (±1) — only when no title matched exactly
  const loose = rank(media.filter((r) => near(r, 1) && (looseTitle(titleOf(r) ?? '', title) || (!!origOf(r) && looseTitle(origOf(r)!, title)))));
  if (loose) return loose;
  // last resort (the final lookup only): the one exact title two years off (TMDB dates vary by region and festival premieres); two such titles are ambiguous, so none
  if (o.lenient) {
    const far = media.filter((r) => strict(r) && near(r, 2));
    if (new Set(far.map((r) => r.id)).size === 1) return far[0]!;
  }
  return null;
}

/** durable store for built rows (state DB kv_cache): the same shape the Researcher / Findable stores use */
export interface RowStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  prune(before: number): number;
  /** key + stamp of every saved row (no values): lets a persist skip rows that did not change */
  stamps?(): { key: string; at: number }[];
  /** drop one saved row (a row that left the snapshot: another day's, or pushed out by the bounds) */
  remove?(key: string): void;
}

/** bump when the row shape or the planner changes: the old snapshot then lives in another namespace and is never read */
export const ROW_SNAPSHOT_NS = 'colrows:v2';
const ROW_SNAPSHOT_MAX_ROWS = 300;
const ROW_SNAPSHOT_MAX_BYTES = 6_000_000;
const ROW_SNAPSHOT_MAX_AGE = 2 * 86_400_000;

export class CollectionsService {
  /** collection discovers and id resolutions: their own cache, so 100+ collections never evict the page caches */
  readonly cache: SwrCache;
  private rows: SwrCache;
  /** Seerr lookups made (tests / bench) */
  lookups = 0;

  /** TMDB itself (TMDB_READ_TOKEN): lists, names and searches read the same on every install (Seerr adds its own region / language
   *  settings and a 6-hour cache of its own); Seerr when unset */
  private tmdb: TmdbClient | null = null;
  useTmdb(t: TmdbClient | null): void {
    this.tmdb = t;
  }

  constructor(private seerr: SeerrClient, private merged: MergedCatalog | null, private region = 'US', private now: () => Date = () => new Date(), private awards: Awards | null = null) {
    this.cache = new SwrCache(() => this.now().getTime(), 6000);
    this.rows = new SwrCache(() => this.now().getTime(), 1500);
  }

  /**
   * Save the last good row snapshot (newest first, bounded by row count and bytes). Returns how many rows were written.
   * Only rows built today (the key carries the Phoenix day) are worth keeping. It runs every 10 min, so a row whose
   * stamp is already saved is not written again, and saved rows that left the snapshot are dropped: the namespace holds
   * one snapshot (≤ 300 rows, ≤ 6 MB), not two days of them (it had grown to 51 MB on the NAS).
   */
  persistRows(store: RowStore): number {
    const today = `|${dayKey(localDay(this.now()))}|`;
    const entries = this.rows.entries(['row:']).filter((e) => e.key.includes(today) && e.value).sort((a, b) => b.at - a.at);
    const saved = new Map((store.stamps?.() ?? []).map((r) => [r.key, r.at]));
    const kept = new Set<string>();
    let bytes = 0;
    let n = 0;
    for (const e of entries) {
      if (kept.size >= ROW_SNAPSHOT_MAX_ROWS) break;
      const json = JSON.stringify(e.value);
      if (bytes + json.length > ROW_SNAPSHOT_MAX_BYTES) continue;
      bytes += json.length;
      kept.add(e.key);
      if (saved.get(e.key) === e.at) continue;
      store.save(e.key, json, e.at);
      n++;
    }
    if (store.remove) for (const k of saved.keys()) if (!kept.has(k)) store.remove(k);
    store.prune(this.now().getTime() - ROW_SNAPSHOT_MAX_AGE);
    return n;
  }

  /**
   * Load the snapshot at start. Rows are seeded already stale (older than the row TTL) so they are served at once and a
   * background refresh still runs on first use; a corrupt record is skipped.
   */
  restoreRows(store: RowStore): number {
    const now = this.now().getTime();
    const today = `|${dayKey(localDay(this.now()))}|`;
    let n = 0;
    for (const r of store.load()) {
      if (now - r.at > ROW_SNAPSHOT_MAX_AGE || !r.key.startsWith('row:') || !r.key.includes(today)) continue;
      try {
        const v = JSON.parse(r.value) as PageRow<SeerrMedia>;
        if (!v || !Array.isArray(v.items)) continue;
        this.rows.seed(r.key, v, Math.min(r.at, now - COLLECTION_TTL.row - 1));
        n++;
      } catch { /* skip */ }
    }
    return n;
  }

  private async searchByName(kind: 'keyword' | 'company', name: string): Promise<number | null> {
    // v2: ids resolved before the literal-name rule below may be a punctuation twin ("mecha!" for "mecha")
    return this.cache.get(`col:${kind}:v2:${normName(name)}`, COLLECTION_TTL.resolve, async () => {
      this.lookups++;
      const tm = this.tmdb;
      const page = tm ? await (kind === 'keyword' ? tm.searchKeyword(name) : tm.searchCompany(name)) : await this.seerr.call<SeerrPage<{ id: number; name: string }>>({ method: 'GET', path: `/search/${kind}`, query: { query: name, page: 1 } });
      const want = normName(name);
      const named = (page?.results ?? []).filter((r) => typeof r?.id === 'number' && typeof r.name === 'string');
      // the name exactly as written first: TMDB holds near-twins that only punctuation tells apart ("mecha!" with 2 titles, listed before "mecha")
      const lit = name.trim().toLowerCase();
      const exact = named.find((r) => r.name.trim().toLowerCase() === lit) ?? named.find((r) => normName(r.name) === want);
      if (exact || kind !== 'company') return exact?.id ?? null;
      // a company whose exact spelling isn't on the first page ("NEON" among "Neon Park", "Neon Rated"): the shortest name that starts with it
      return named.filter((r) => normName(r.name).startsWith(want)).sort((a, b) => a.name.length - b.name.length)[0]?.id ?? null;
    });
  }

  private search(title: string, page = 1): Promise<SeerrResult[]> {
    return this.cache.get(`col:search:${normTitle(title)}${page > 1 ? `:p${page}` : ''}`, COLLECTION_TTL.resolve, async () => {
      this.lookups++;
      return ((this.tmdb ? await this.tmdb.search('multi', title, page) : await this.seerr.search(title, undefined, page)).results ?? []) as SeerrResult[];
    });
  }

  /**
   * a curated title -> its TMDB record. A pinned id is fetched directly. Otherwise: search as written, then without the subtitle
   * ("Pushpa: The Rise - Part 1" -> "Pushpa"), then the second result page of each; the first search whose results hold the title wins,
   * and only when none does is the lenient year rule tried across everything found.
   */
  private async resolveTitle(k: 'm' | 's', title: string, year: number, tmdbId?: number): Promise<SeerrMedia | null> {
    const kind: MediaKind = k === 'm' ? 'movie' : 'tv';
    if (tmdbId) {
      this.lookups++;
      if (this.tmdb) {
        const r = await this.tmdb.title(kind, tmdbId);
        if (r && isMedia(r)) return r;
      }
      const d = kind === 'movie' ? await this.seerr.movie(tmdbId) : await this.seerr.tv(tmdbId);
      return { ...(d as object), id: tmdbId, mediaType: kind, genreIds: (d as { genres?: { id: number }[] }).genres?.map((g) => g.id) } as unknown as SeerrMedia;
    }
    const seen: SeerrResult[] = [];
    for (const page of [1, 2]) {
      for (const q of titleQueries(title)) {
        const res = await this.search(q, page);
        seen.push(...res);
        const hit = pickTitle(res, kind, title, year);
        if (hit) return hit;
      }
    }
    return pickTitle(seen, kind, title, year, { lenient: true });
  }

  readonly backend: CollectionBackend<SeerrMedia> = {
    discover: async (q) => {
      const key = `col:discover:${JSON.stringify(q)}`;
      let half = false;
      const list = await this.cache.getAligned(key, COLLECTION_TTL.discover, async () => {
        this.lookups++;
        // two pages (40 titles): a collection or brand shelf that filters by language / votes still has a full row afterwards
        const tm = this.tmdb;
        const get = (page: number): Promise<SeerrPage<SeerrResult>> => {
          if (tm) return tm.discover(q.kind, tmdbCatalogParams(q), page);
          const params = { ...collectionDiscoverParams(q), page };
          return q.kind === 'movie' ? this.seerr.discoverMovies(params) : this.seerr.discoverTv(params);
        };
        // the planner's page n is TMDB's pages 2n-1 and 2n (page 2 used to read pages 1-2 again: a deeper read added nothing)
        const p1 = 2 * Math.max(1, q.page ?? 1) - 1;
        const first = await get(p1);
        const second = (first.results?.length ?? 0) >= 20 && (first.totalPages ?? p1 + 1) > p1 ? await get(p1 + 1).catch(() => ((half = true), null)) : null;
        return [...(first.results ?? []), ...(second?.results ?? [])].map((r) => candidateFromSeerr({ ...r, mediaType: q.kind } as SeerrMedia));
      });
      // half a list (the second page failed) serves this once; it is not the list for the next six hours
      if (half) this.cache.renewSoon(key, COLLECTION_TTL.discover);
      return list;
    },
    trending: () => this.merged?.backend.trending() ?? Promise.resolve([]),
    netflix: async () => null,
    keyword: (name) => this.searchByName('keyword', name),
    company: (name) => this.searchByName('company', name),
    // TMDB's own discover ORs companies and filters series by company; Seerr's takes one studio, films only
    orCompanies: () => !!this.tmdb,
    seed: (s: Seed) =>
      this.cache.get(`col:seed:${s.kind}:${normTitle(s.title)}:${s.year}:${s.take}:${s.match ?? ''}`, COLLECTION_TTL.resolve, async (): Promise<SeedResult<SeerrMedia> | null> => {
        const hit = pickTitle(await this.search(s.title), s.kind, s.title, s.year);
        if (!hit) return null;
        this.lookups++;
        if (s.take === 'network') {
          const d = (await this.seerr.tv(hit.id)) as SeerrTvDetails & { networks?: { id: number; name?: string }[] };
          const all = (d.networks ?? []).filter((x) => typeof x?.id === 'number');
          const re = s.match ? new RegExp(s.match, 'i') : null;
          const picked = re ? all.filter((x) => re.test((x.name ?? '').trim())) : all.slice(0, 1);
          return picked.length ? { network: picked[0]!.id, networks: picked.map((x) => x.id) } : null;
        }
        const d = (await this.seerr.movie(hit.id)) as SeerrMovieDetails;
        if (!d.collection?.id) return null;
        this.lookups++;
        if (this.tmdb) return { parts: ((await this.tmdb.collection(d.collection.id)).results as SeerrMovieResult[]).map((p) => candidateFromSeerr({ ...p, mediaType: 'movie' })) };
        const col = await this.seerr.call<{ id: number; name?: string; parts?: SeerrMovieResult[] }>({ method: 'GET', path: `/collection/${d.collection.id}` });
        return { parts: (col.parts ?? []).map((p) => candidateFromSeerr({ ...p, mediaType: 'movie' })) };
      }),
    award: async (id) => this.awards?.winners(id) ?? [],
    titles: async (list: readonly TitleRef[]) => {
      const out = await Promise.all(
        list.map(([k, title, year, tmdbId]) =>
          this.cache.get(`col:title:${k}:${normTitle(title)}:${year}${tmdbId ? `:#${tmdbId}` : ''}`, COLLECTION_TTL.resolve, async () => {
            const hit = await this.resolveTitle(k, title, year, tmdbId);
            return hit ? candidateFromSeerr(hit) : null;
          }).catch(() => null),
        ),
      );
      return out.filter((c): c is Candidate<SeerrMedia> => !!c);
    },
  };

  /**
   * One collection's row, cached per (collection, kind, kids ceiling, Phoenix day) for 30 min (stale-while-revalidate):
   * the first visit pays the upstream calls, every later one — any profile — is a cache hit.
   */
  row(id: string, o: { kids?: boolean; kidsMaxCert?: string; kind?: MediaKind; date?: Date; limit?: number; anySeason?: boolean } & PlanBounds = {}): Promise<PageRow<SeerrMedia> | null> {
    const def = collectionById(id);
    if (!def) return Promise.resolve(null);
    const at = o.date ?? this.now();
    // a collection page lists everything that fits: it asks for more ("Show more") until the list runs out, up to 1000 titles
    const limit = Math.min(COLLECTION_PAGE_MAX, Math.max(4, o.limit ?? 20));
    const key = `row:${id}|${o.kind ?? 'all'}|${o.kids ? `kids:${o.kidsMaxCert ?? 'PG'}` : 'all'}|${dayKey(localDay(at))}|${limit}${o.anySeason ? '|any' : ''}`;
    // clock-aligned (30-minute windows): a row built in an earlier window is rebuilt before it is served, so every install lists the
    // collection from the same window's lists
    return this.rows
      .getAligned(key, COLLECTION_TTL.row, () => planCollection(this.backend, def, { now: at, region: this.region, kind: o.kind, kids: o.kids, kidsMaxCert: o.kidsMaxCert, limit, anySeason: o.anySeason, pages: Math.min(251, Math.ceil(limit / 20) + 1), concurrency: o.concurrency ?? 4 }))
      .then((r) => {
        // an empty answer isn't kept (Seerr may have been down); the lookups behind it are cached, so asking again is cheap
        if (!r) this.rows.invalidate(key);
        return r;
      });
  }
}

/**
 * Which in-season collections the season tiles / lanes show, from each one's read: four titles or more → shown; a read that did not finish
 * (deadline, Seerr / TMDB failing) → UNKNOWN: shown and listed as pending (asked again); a finished read under four titles → left out.
 */
export function classifySeasonal(ids: readonly string[], reads: readonly { n: number; partial: boolean }[]): { ids: string[]; pending: string[] } {
  const out: string[] = [];
  const pending: string[] = [];
  ids.forEach((id, i) => {
    const r = reads[i] ?? { n: 0, partial: true };
    if (r.n >= 4) out.push(id);
    else if (r.partial) {
      out.push(id);
      pending.push(id);
    }
  });
  return { ids: out, pending };
}

/**
 * the most titles one collection page lists. 1000 cut the big studios short (15 Dec 2026 audit: Warner, Universal and Sony stopped at exactly
 * 1,000 of ~4,500 / 3,700 / 3,700; The Dark Knight Rises, Jurassic Park, Shrek 2 were missing). Each kind reads limit/20 + 1 TMDB pages
 * (20 titles a page, the most popular first, every page cached), so a deep Browse all reads as far as the list really goes.
 */
export const COLLECTION_PAGE_MAX = 5000;

/** how long a tile's page is kept waiting for its film series */
export const TILE_SERIES_ANSWER_MS = 6_000;

/** what the route needs from the catalog (LiveCatalog.collectionRow) */
export interface CollectionRowSource<S> {
  seasonalFilled?(s: S, date?: Date): Promise<{ ids: string[]; pending: string[] }>;
  collectionRow(s: S, id: string, o: { kind?: MediaKind; date?: Date; limit?: number; budgetMs?: number }): Promise<{ row: Row | null; partial: boolean }>;
  /** a tile page's series rows (TMDB collections of its films) */
  tileSeries?(s: S, tileId: string): Promise<{ rows: Row[] }>;
}

/** GET /api/collections/:id?kind=movie|show&limit=&date=YYYY-MM-DD → { id, row, partial } */
export function registerCollectionRoutes<S>(app: FastifyInstance, catalog: CollectionRowSource<S>, session: (req: FastifyRequest) => S): void {
  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/api/collections/:id', async (req, reply) => {
    const s = session(req);
    const { id } = req.params;
    if (!collectionById(id)) return reply.code(404).send({ error: 'Unknown collection' });
    const k = req.query.kind;
    const kind: MediaKind | undefined = k === 'movie' ? 'movie' : k === 'show' || k === 'tv' ? 'tv' : undefined;
    const limit = req.query.limit ? Number(req.query.limit) || undefined : undefined;
    const date = parseDateOverride(req.query.date, new Date());
    // the page waits for the real list on a cold cache rather than answering "0 titles" (12 s at most)
    const r = await catalog.collectionRow(s, id, { kind, date, limit, budgetMs: 12_000 });
    if (r.partial) reply.header('x-evsiu-partial', '1');
    // a full answer may have more behind it: the page offers "Show more" (a bigger limit) until a read comes back short
    const n = r.row?.items.length ?? 0;
    // a partial answer (the list is still being built) is never the end of it: "more" stays open so the page asks again (20 Dec 2026)
    return { id, row: r.row, partial: r.partial, hasMore: !!limit && limit < COLLECTION_PAGE_MAX && (r.partial || n >= limit - 10) };
  });
  /** GET /api/tiles/:id/series → { rows }: the tile's film series (The Avengers, Iron Man …), each in release order */
  app.get<{ Params: { id: string } }>('/api/tiles/:id/series', async (req) => {
    if (!catalog.tileSeries) return { rows: [] };
    // the page leaves them for the next visit after a few seconds anyway (web tileRows.ts): a request left open would hold one of the
    // browser's few connections while the next page needs them. The work goes on and is there for the next visit.
    return await withTimeout(catalog.tileSeries(session(req), req.params.id), TILE_SERIES_ANSWER_MS, { rows: [] });
  });
  /** GET /api/seasonal-filled?date= → { ids, pending }: the in-season collections that have titles for this profile (the Seasonal tile, page and lanes show only these); `pending` ones could not be read yet (kept in ids, ask again) */
  app.get<{ Querystring: Record<string, string> }>('/api/seasonal-filled', async (req) => {
    const s = session(req);
    const date = parseDateOverride(req.query.date, new Date());
    if (!catalog.seasonalFilled) return { ids: null, pending: [] };
    return await catalog.seasonalFilled(s, date);
  });
}

/**
 * GET /api/brands → the brand shelf's artwork as signed proxy URLs: every brand's logo (TMDB studio / network mark). Static data (shared/catalog/brands.ts), so it is cacheable for a day; the signing
 * happens in the global onSend hook like any other image URL. Which tiles a profile sees is decided by the client from
 * the same registry (Kids: family houses only) and every title behind a tile still goes through the BFF's rating check.
 */
export function registerBrandRoutes(app: FastifyInstance, resolver?: { brandLogo(kind: 'company' | 'network', id: number, match: string): string | undefined; brandVerdict?(kind: 'company' | 'network', id: number): 'logo' | 'none' | 'unknown'; resolveBrands(list: { kind: 'company' | 'network'; id: number; match: string }[], ms?: number): Promise<void> }, artDir?: string, tiles?: { retired(): string[]; added(): AddedTile[] }): void {
  app.get('/api/brands', async (_req, reply) => {
    const logos: Record<string, ImageRef> = {};
    // brands with no fixed logo file: their TMDB company / network mark (first call waits ≤1.5 s, then it is remembered)
    if (resolver) await resolver.resolveBrands(BRANDS.filter((b) => !b.logo && b.tmdb).map((b) => b.tmdb!));
    const unresolved: string[] = [];
    for (const b of BRANDS) {
      const file = b.logo ?? (b.tmdb && resolver ? resolver.brandLogo(b.tmdb.kind, b.tmdb.id, b.tmdb.match) : undefined);
      const img = file ? tmdbImg('w500', file) : undefined;
      if (img) logos[b.id] = img;
      // no mark yet and no "has none" verdict either (the lookup was still running / hit a hiccup): worth asking again soon
      else if (b.tmdb && resolver?.brandVerdict && resolver.brandVerdict(b.tmdb.kind, b.tmdb.id) === 'unknown') unresolved.push(b.id);
    }
    // the studio's own tile art: files named <brand id>.jpg|png|webp in the brand-art folder (see docs); the tile uses it instead of the drawn scene
    const backgrounds: Record<string, string> = {};
    if (artDir) for (const b of BRANDS) { const f = brandArtFile(artDir, b.id); if (f) backgrounds[b.id] = `/api/brandart/${b.id}`; }
    // an incomplete answer must not be cached for an hour (the browser would keep the lettering all that time)
    // tiles that changed on their own (catalog/tile-keeper.ts: confirmed over several days, undoable in Settings)
    const retired = tiles?.retired() ?? [];
    const added = tiles?.added() ?? [];
    for (const t of added) if (t.logo) logos[t.id] = tmdbImg('w500', t.logo)!;
    reply.header('cache-control', unresolved.length ? 'private, no-store' : 'private, max-age=3600');
    return { logos, backgrounds, ...(retired.length ? { retired } : {}), ...(added.length ? { added } : {}), ...(unresolved.length ? { pending: unresolved } : {}) };
  });
  app.get<{ Params: { id: string } }>('/api/brandart/:id', async (req, reply) => {
    const f = artDir && BRANDS.some((b) => b.id === req.params.id) ? brandArtFile(artDir, req.params.id) : undefined;
    if (!f) return reply.code(404).send({ error: 'No art for this tile' });
    return reply.header('content-type', f.type).header('cache-control', 'public, max-age=3600').send(readFileSync(f.path));
  });
}

const ART_TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
function brandArtFile(dir: string, id: string): { path: string; type: string } | undefined {
  for (const ext of Object.keys(ART_TYPES)) {
    const path = join(dir, `${id}.${ext}`);
    if (existsSync(path)) return { path, type: ART_TYPES[ext]! };
  }
  return undefined;
}

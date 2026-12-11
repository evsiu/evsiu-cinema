// The Map's galaxy on the server: a weekly crawl of TMDB for every released movie and show with 10+ votes (about 128,500 on
// 11 Dec 2026), then links → taste regions → 3D layout (shared/galaxy, in a worker thread so requests never wait on it).
//
//   list     TMDB discover with vote_count.gte, split by release date into slices of at most 10,000 (TMDB stops at page 500),
//            about 6,500 calls a week
//   fetch    one call per title: /{movie|tv}/{id}?append_to_response=recommendations,keywords,credits. New titles always,
//            known ones again after 30 days (a quarter of those per run), so a week costs a few thousand calls after the
//            first fill (~135,000 calls, about two hours at 20 a second)
//   build    shared/galaxy/build.ts, warm-started from last week's galaxy so it keeps its shape
//
// Everything lives in CACHE_DIR/galaxy/ (titles.db ~45 MB, galaxy.bin ~1.8 MB, links.bin ~17 MB, names.txt ~2.5 MB): cache,
// not state (not in the nightly state backups; a lost folder is rebuilt). GALAXY=off turns it off.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { brotliCompressSync, constants as zc } from 'node:zlib';
import { buildGalaxy } from '../../../shared/galaxy/build';
import { packGalaxy, unpackGalaxy } from '../../../shared/galaxy/pack';
import { galaxyKey, keyKind, keyTmdbId, type GLink, type GTitle, type Galaxy, type GalaxyKind, type LinkWhy } from '../../../shared/galaxy/types';

type Raw = Record<string, unknown>;

export interface GalaxyTmdb {
  /** raw TMDB discover page (TMDB parameter names) */
  discover(kind: GalaxyKind, params: Record<string, string | number>, page: number): Promise<{ total_results: number; total_pages: number; results: Raw[] }>;
  /** raw TMDB details with append_to_response */
  details(kind: GalaxyKind, id: number): Promise<Raw | null>;
}

export interface GalaxyOptions {
  dir: string;
  tmdb: GalaxyTmdb;
  minVotes?: number;
  /** TMDB calls a second */
  rps?: number;
  concurrency?: number;
  refreshDays?: number;
  now?: () => number;
  log?: (m: string, d?: object) => void;
  /** run the build here instead of a worker thread (tests) */
  inline?: boolean;
  /** today, YYYY-MM-DD (tests) */
  today?: () => string;
  /** most results one discover slice can list (TMDB: 10,000) */
  maxPerSlice?: number;
}

export interface GalaxyStatus {
  state: 'idle' | 'listing' | 'fetching' | 'building' | 'off';
  /** titles in the last built galaxy */
  titles: number;
  builtAt?: number;
  /** progress of the running stage */
  done?: number;
  total?: number;
  lastError?: string;
}

/** a link as the node endpoint answers it */
export interface GalaxyNodeLink {
  key: number;
  title: string;
  year: number;
  why: LinkWhy;
  /** the keyword or person behind the link */
  label?: string;
  w: number;
}

export interface GalaxyNode {
  key: number;
  kind: GalaxyKind;
  tmdbId: number;
  title: string;
  year: number;
  poster?: string;
  votes: number;
  rating: number;
  region: number;
  links: GalaxyNodeLink[];
}

const MAX_DISCOVER = 10_000;
const LINKS_PER = 12;
const WHY: LinkWhy[] = ['franchise', 'fans', 'people', 'keyword', 'genre'];

export class GalaxyService {
  private db: DatabaseSync;
  private st: GalaxyStatus = { state: 'idle', titles: 0 };
  private running?: Promise<void>;
  private gal?: { galaxy: Galaxy; bin: Buffer; br: Buffer; etag: string; names: string; namesBr: Buffer; index: Map<number, number>; links: { to: Int32Array; w: Uint8Array; why: Uint8Array; ref: Int32Array } };
  private readonly o: Required<Omit<GalaxyOptions, 'log' | 'inline' | 'today'>> & Pick<GalaxyOptions, 'log' | 'inline' | 'today'>;

  constructor(opt: GalaxyOptions) {
    this.o = { minVotes: 10, rps: 20, concurrency: 6, refreshDays: 30, now: Date.now, maxPerSlice: MAX_DISCOVER, ...opt };
    mkdirSync(opt.dir, { recursive: true });
    this.db = new DatabaseSync(join(opt.dir, 'titles.db'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS titles (key INTEGER PRIMARY KEY, at INTEGER NOT NULL, listed INTEGER NOT NULL, j TEXT);
      CREATE TABLE IF NOT EXISTS names (id INTEGER PRIMARY KEY, name TEXT NOT NULL);`);
    this.load();
  }

  status(): GalaxyStatus {
    return { ...this.st, titles: this.gal?.galaxy.keys.length ?? 0, builtAt: this.gal?.galaxy.builtAt };
  }

  /** the galaxy file (brotli when the client takes it) */
  file(): { body: Buffer; br: Buffer; etag: string } | undefined {
    return this.gal && { body: this.gal.bin, br: this.gal.br, etag: this.gal.etag };
  }

  /** "Title (year)" per title, one a line, in galaxy order (search and hover read it) */
  names(): { body: string; br: Buffer; etag: string } | undefined {
    return this.gal && { body: this.gal.names, br: this.gal.namesBr, etag: this.gal.etag };
  }

  /** one title with its links and their reasons */
  node(key: number): GalaxyNode | undefined {
    const g = this.gal;
    const i = g?.index.get(key);
    if (!g || i === undefined) return undefined;
    const t = this.title(key);
    if (!t) return undefined;
    const links: GalaxyNodeLink[] = [];
    for (let e = i * LINKS_PER; e < (i + 1) * LINKS_PER; e++) {
      const to = g.links.to[e]!;
      if (to < 0) break;
      const ok = g.galaxy.keys[to]!;
      const o = this.title(ok);
      if (!o) continue;
      const why = WHY[g.links.why[e]!]!;
      const ref = g.links.ref[e]!;
      links.push({ key: ok, title: o.t, year: o.y, why, w: g.links.w[e]! / 255, ...(ref > 0 && (why === 'keyword' || why === 'people') ? { label: this.name(why === 'people' ? -ref : ref) } : {}) });
    }
    return { key, kind: keyKind(key), tmdbId: keyTmdbId(key), title: t.t, year: t.y, poster: t.p, votes: t.v, rating: t.r, region: g.galaxy.region[i]!, links };
  }

  /** the index of a key in the galaxy (-1 = not in it) */
  indexOf(key: number): number {
    return this.gal?.index.get(key) ?? -1;
  }

  /** start a run unless one is running or the galaxy is younger than `maxAgeMs` */
  ensure(maxAgeMs = 7 * 86_400_000): Promise<void> {
    if (this.running) return this.running;
    const built = this.gal?.galaxy.builtAt ?? 0;
    if (built && this.o.now() - built < maxAgeMs) return Promise.resolve();
    this.running = this.run()
      .catch((e: unknown) => {
        this.st.lastError = e instanceof Error ? e.message : String(e);
        this.o.log?.('galaxy:error', { error: this.st.lastError });
      })
      .finally(() => {
        this.st.state = 'idle';
        this.st.done = this.st.total = undefined;
        this.running = undefined;
      });
    return this.running;
  }

  async run(): Promise<void> {
    const t0 = this.o.now();
    this.st = { state: 'listing', titles: this.st.titles, done: 0 };
    const listed = new Map<number, number>();
    for (const kind of ['movie', 'tv'] as const) await this.list(kind, listed);
    this.o.log?.('galaxy:listed', { titles: listed.size, ms: this.o.now() - t0 });
    // what to fetch: new titles, then the stalest quarter of those past the refresh age
    const have = new Map<number, number>();
    for (const r of this.db.prepare('SELECT key, at FROM titles WHERE j IS NOT NULL').all() as { key: number; at: number }[]) have.set(r.key, r.at);
    const fresh = this.o.now() - this.o.refreshDays * 86_400_000;
    const missing = [...listed.keys()].filter((k) => !have.has(k));
    const stale = [...listed.keys()].filter((k) => (have.get(k) ?? Infinity) < fresh).sort((a, b) => have.get(a)! - have.get(b)!);
    const todo = [...missing, ...stale.slice(0, Math.ceil(stale.length / 4))];
    this.st = { state: 'fetching', titles: this.st.titles, done: 0, total: todo.length };
    const mark = this.db.prepare('UPDATE titles SET listed = ? WHERE key = ?');
    const now = this.o.now();
    this.db.exec('BEGIN');
    for (const k of listed.keys()) mark.run(now, k);
    this.db.exec('COMMIT');
    await this.fetchAll(todo);
    // titles TMDB no longer lists with enough votes (or removed) leave the galaxy after two weeks unlisted
    this.db.prepare('DELETE FROM titles WHERE listed < ?').run(now - 14 * 86_400_000);
    this.st = { state: 'building', titles: this.st.titles, done: 0, total: 1 };
    await this.build();
    this.o.log?.('galaxy:built', { titles: this.gal?.galaxy.keys.length, regions: this.gal?.galaxy.regions.length, ms: this.o.now() - t0 });
  }

  // ---- listing ----
  private async list(kind: GalaxyKind, out: Map<number, number>): Promise<void> {
    const dateKey = kind === 'movie' ? 'primary_release_date' : 'first_air_date';
    const today = this.o.today?.() ?? new Date(this.o.now()).toISOString().slice(0, 10);
    const base = { 'vote_count.gte': this.o.minVotes, sort_by: 'primary_release_date.asc', include_adult: 'false' } as Record<string, string | number>;
    if (kind === 'tv') base.sort_by = 'first_air_date.asc';
    const leaves: { gte: string; lte: string; total: number }[] = [];
    const split = async (gte: string, lte: string): Promise<void> => {
      const first = await this.call(() => this.o.tmdb.discover(kind, { ...base, [`${dateKey}.gte`]: gte, [`${dateKey}.lte`]: lte }, 1));
      const total = first.total_results;
      if (!total) return;
      if (total <= this.o.maxPerSlice || gte === lte) {
        leaves.push({ gte, lte, total });
        for (const r of first.results) this.keep(kind, r, out);
        return;
      }
      const mid = midDate(gte, lte);
      await split(gte, mid);
      await split(nextDay(mid), lte);
    };
    await split('1870-01-01', today);
    this.st.total = (this.st.total ?? 0) + leaves.reduce((a, l) => a + Math.min(Math.ceil(this.o.maxPerSlice / 20), Math.ceil(l.total / 20)), 0);
    const pages: (() => Promise<void>)[] = [];
    for (const l of leaves)
      for (let p = 2; p <= Math.min(Math.ceil(this.o.maxPerSlice / 20), Math.ceil(l.total / 20)); p++)
        pages.push(async () => {
          const r = await this.call(() => this.o.tmdb.discover(kind, { ...base, [`${dateKey}.gte`]: l.gte, [`${dateKey}.lte`]: l.lte }, p));
          for (const x of r.results) this.keep(kind, x, out);
          this.st.done = (this.st.done ?? 0) + 1;
        });
    await this.pool(pages);
  }

  private keep(kind: GalaxyKind, r: Raw, out: Map<number, number>): void {
    if (r.adult || Number(r.vote_count ?? 0) < this.o.minVotes) return;
    out.set(galaxyKey(kind, Number(r.id)), Number(r.vote_count ?? 0));
  }

  // ---- fetching ----
  private async fetchAll(keys: number[]): Promise<void> {
    const put = this.db.prepare('INSERT INTO titles (key, at, listed, j) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at, j = excluded.j');
    const putName = this.db.prepare('INSERT OR REPLACE INTO names (id, name) VALUES (?, ?)');
    let batch: { key: number; t: GTitle | null; names: [number, string][] }[] = [];
    const flush = () => {
      if (!batch.length) return;
      this.db.exec('BEGIN');
      const now = this.o.now();
      for (const b of batch) {
        put.run(b.key, now, now, b.t ? JSON.stringify(b.t) : null);
        for (const [id, n] of b.names) putName.run(id, n);
      }
      this.db.exec('COMMIT');
      batch = [];
    };
    await this.pool(
      keys.map((key) => async () => {
        const kind = keyKind(key);
        const raw = await this.call(() => this.o.tmdb.details(kind, keyTmdbId(key))).catch(() => null);
        if (raw) batch.push({ key, ...toTitle(kind, raw) });
        this.st.done = (this.st.done ?? 0) + 1;
        if (batch.length >= 200) flush();
      }),
    );
    flush();
  }

  // ---- building ----
  private async build(): Promise<void> {
    const titles: GTitle[] = [];
    for (const r of this.db.prepare('SELECT j FROM titles WHERE j IS NOT NULL').all() as { j: string }[]) titles.push(JSON.parse(r.j) as GTitle);
    const names = new Map<number, string>();
    for (const r of this.db.prepare('SELECT id, name FROM names WHERE id > 0').all() as { id: number; name: string }[]) names.set(r.id, r.name);
    const prevBin = this.gal?.bin;
    const res = this.o.inline ? buildInline(titles, names, prevBin, this.o.now()) : await buildInWorker(titles, names, prevBin, this.o.now(), (d, t) => ((this.st.done = d), (this.st.total = t)));
    const dir = this.o.dir;
    writeAtomic(join(dir, 'galaxy.bin'), res.bin);
    writeAtomic(join(dir, 'links.bin'), Buffer.from(res.links.buffer, res.links.byteOffset, res.links.byteLength));
    this.load();
  }

  private load(): void {
    const dir = this.o.dir;
    const gp = join(dir, 'galaxy.bin'), lp = join(dir, 'links.bin');
    if (!existsSync(gp) || !existsSync(lp)) return;
    try {
      const bin = readFileSync(gp);
      const galaxy = unpackGalaxy(new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength));
      const n = galaxy.keys.length;
      const lb = readFileSync(lp);
      if (lb.byteLength !== n * LINKS_PER * 10) throw new Error('links file does not match the galaxy');
      const links = unpackLinks(new Uint8Array(lb.buffer, lb.byteOffset, lb.byteLength), n);
      const index = new Map<number, number>();
      galaxy.keys.forEach((k, i) => index.set(k, i));
      const lines: string[] = new Array(n);
      const get = this.db.prepare('SELECT j FROM titles WHERE key = ?');
      galaxy.keys.forEach((k, i) => {
        const r = get.get(k) as { j?: string } | undefined;
        const t = r?.j ? (JSON.parse(r.j) as GTitle) : undefined;
        lines[i] = t ? `${t.t.replace(/\n/g, ' ')}${t.y ? ` (${t.y})` : ''}` : '';
      });
      const names = lines.join('\n');
      const q = { params: { [zc.BROTLI_PARAM_QUALITY]: 9 } };
      this.gal = { galaxy, bin, br: brotliCompressSync(bin, q), etag: `"g${galaxy.builtAt}"`, names, namesBr: brotliCompressSync(Buffer.from(names), q), index, links };
    } catch (e) {
      this.o.log?.('galaxy:load-failed', { error: e instanceof Error ? e.message : String(e) });
    }
  }

  private title(key: number): GTitle | undefined {
    const r = this.db.prepare('SELECT j FROM titles WHERE key = ?').get(key) as { j?: string } | undefined;
    return r?.j ? (JSON.parse(r.j) as GTitle) : undefined;
  }

  /** keyword names are stored under their id, people under minus their id */
  private name(id: number): string | undefined {
    return (this.db.prepare('SELECT name FROM names WHERE id = ?').get(id) as { name?: string } | undefined)?.name;
  }

  // ---- TMDB pacing: at most `rps` calls a second, `concurrency` at once, a 429 backs off ----
  private nextAt = 0;
  private async call<T>(f: () => Promise<T>, tries = 4): Promise<T> {
    const gap = 1000 / this.o.rps;
    const wait = Math.max(0, this.nextAt - Date.now());
    this.nextAt = Math.max(this.nextAt, Date.now()) + gap;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      return await f();
    } catch (e) {
      if (tries <= 1) throw e;
      await new Promise((r) => setTimeout(r, (5 - tries) * 2000 * (/429/.test(String(e)) ? 3 : 1)));
      return this.call(f, tries - 1);
    }
  }

  private async pool(jobs: (() => Promise<void>)[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const j = jobs[next++]!;
        await j().catch(() => undefined);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.o.concurrency, jobs.length) }, worker));
  }

  close(): void {
    this.db.close();
  }
}

/** TMDB details (with recommendations, keywords, credits appended) → the compact title the galaxy is built from */
export function toTitle(kind: GalaxyKind, r: Raw): { t: GTitle | null; names: [number, string][] } {
  const names: [number, string][] = [];
  const date = String((kind === 'movie' ? r.release_date : r.first_air_date) ?? '');
  const title = String((kind === 'movie' ? r.title : r.name) ?? '');
  if (!title || r.adult) return { t: null, names };
  const kwRaw = ((r.keywords as Raw | undefined)?.[kind === 'movie' ? 'keywords' : 'results'] as Raw[] | undefined) ?? [];
  const kw = kwRaw.slice(0, 40).map((k) => (names.push([Number(k.id), String(k.name ?? '')]), Number(k.id)));
  const credits = (r.credits as Raw | undefined) ?? {};
  const crew = ((credits.crew as Raw[] | undefined) ?? []).filter((c) => c.job === 'Director');
  const makers = kind === 'tv' ? ((r.created_by as Raw[] | undefined) ?? []) : crew;
  const cast = ((credits.cast as Raw[] | undefined) ?? []).slice(0, 6);
  const pp: number[] = [];
  for (const p of [...makers.slice(0, 2), ...cast]) {
    const id = Number(p.id);
    if (!id || pp.includes(id)) continue;
    pp.push(id);
    names.push([-id, String(p.name ?? '')]);
  }
  const recs = (((r.recommendations as Raw | undefined)?.results as Raw[] | undefined) ?? [])
    .filter((x) => !x.adult)
    .map((x) => galaxyKey((x.media_type as GalaxyKind | undefined) ?? kind, Number(x.id)));
  const coll = (r.belongs_to_collection as Raw | null | undefined)?.id;
  const t: GTitle = {
    key: galaxyKey(kind, Number(r.id)),
    t: title,
    y: /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : 0,
    v: Number(r.vote_count ?? 0),
    r: Math.round(Number(r.vote_average ?? 0) * 10) / 10,
    ...(r.poster_path ? { p: String(r.poster_path) } : {}),
    g: ((r.genres as Raw[] | undefined) ?? []).map((g) => Number(g.id)),
    ...(r.original_language ? { l: String(r.original_language) } : {}),
    kw,
    pp,
    rec: recs.slice(0, 20),
    ...(coll ? { c: Number(coll) } : {}),
  };
  return { t, names: names.filter(([, n]) => n) };
}

// ---- links file: per title 12 slots of to i32, ref i32, w u8, why u8 (column by column) ----
export function packLinks(links: GLink[][]): Uint8Array {
  const n = links.length, m = n * LINKS_PER;
  const to = new Int32Array(m).fill(-1), ref = new Int32Array(m), w = new Uint8Array(m), why = new Uint8Array(m);
  links.forEach((ls, i) =>
    ls.slice(0, LINKS_PER).forEach((l, e) => {
      const s = i * LINKS_PER + e;
      to[s] = l.to;
      ref[s] = l.ref ?? 0;
      w[s] = Math.round(l.w * 255);
      why[s] = Math.max(0, WHY.indexOf(l.why));
    }),
  );
  const out = new Uint8Array(m * 10);
  out.set(new Uint8Array(to.buffer), 0);
  out.set(new Uint8Array(ref.buffer), m * 4);
  out.set(w, m * 8);
  out.set(why, m * 9);
  return out;
}

export function unpackLinks(b: Uint8Array, n: number): { to: Int32Array; w: Uint8Array; why: Uint8Array; ref: Int32Array } {
  const m = n * LINKS_PER;
  const copy = b.slice();
  return { to: new Int32Array(copy.buffer, 0, m), ref: new Int32Array(copy.buffer, m * 4, m), w: copy.subarray(m * 8, m * 9), why: copy.subarray(m * 9, m * 10) };
}

export interface BuildResult {
  bin: Uint8Array;
  links: Uint8Array;
}

export function buildInline(titles: GTitle[], names: Map<number, string>, prevBin: Uint8Array | undefined, now: number, onTick?: (d: number, t: number) => void): BuildResult {
  let prev: Galaxy | undefined;
  try {
    prev = prevBin ? unpackGalaxy(prevBin) : undefined;
  } catch {
    prev = undefined;
  }
  const { galaxy, links } = buildGalaxy(titles, (id) => names.get(id), { prev, now, onProgress: (s, d, t) => s === 'layout' && onTick?.(d, t) });
  return { bin: packGalaxy(galaxy), links: packLinks(links) };
}

async function buildInWorker(titles: GTitle[], names: Map<number, string>, prevBin: Uint8Array | undefined, now: number, onTick: (d: number, t: number) => void): Promise<BuildResult> {
  const { Worker } = await import('node:worker_threads');
  const file = new URL('./galaxy-worker.mjs', import.meta.url);
  if (!existsSync(file)) return buildInline(titles, names, prevBin, now, onTick);
  return new Promise((resolve, reject) => {
    const w = new Worker(file, { workerData: { titles, names: [...names], prevBin, now }, resourceLimits: { maxOldGenerationSizeMb: 3072 } });
    w.on('message', (m: { tick?: [number, number]; done?: BuildResult; error?: string }) => {
      if (m.tick) onTick(m.tick[0], m.tick[1]);
      if (m.done) resolve(m.done);
      if (m.error) reject(new Error(m.error));
    });
    w.on('error', reject);
    w.on('exit', (c) => c && reject(new Error(`galaxy worker exited ${c}`)));
  });
}

function writeAtomic(path: string, data: Uint8Array): void {
  writeFileSync(path + '.tmp', data);
  renameSync(path + '.tmp', path);
}

function midDate(a: string, b: string): string {
  const t = (Date.parse(`${a}T00:00:00Z`) + Date.parse(`${b}T00:00:00Z`)) / 2;
  return new Date(Math.floor(t / 86_400_000) * 86_400_000).toISOString().slice(0, 10);
}
function nextDay(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

// Shared plumbing of the free open-data modules (server/src/open/*, server/src/sync/*): kill switch, health state, rate budget, polite
// User-Agent, and a stored copy per URL (gzip disk cache by TTL class, the stale copy when the source fails). A module that is switched
// off or hidden throws OpenUnavailable, which the route turns into `available:false` so the page simply leaves the panel out.
import { isEnabled, type HealthBook } from '../source-health';
import { politeFetch, TTL_CLASS, type DiskCache, type RateLimiter, type TtlClass } from '../sports-infra';

export class OpenUnavailable extends Error {
  constructor(public source: string, why: string) { super(`${source}: ${why}`); }
}
export interface OpenCtxOptions { f: typeof fetch; disk?: DiskCache; health?: HealthBook; limiter?: RateLimiter; now?: () => number }
export interface Loaded<T> { value: T; stale: boolean; at: number }

export class OpenCtx {
  private mem = new Map<string, { at: number; v: unknown }>();
  private get_: ReturnType<typeof politeFetch>;
  readonly now: () => number;
  constructor(private o: OpenCtxOptions) {
    this.get_ = politeFetch(o.f, o.limiter);
    this.now = o.now ?? Date.now;
  }
  /** may this source be used at all right now? */
  gate(source: string): void {
    if (!isEnabled(source)) throw new OpenUnavailable(source, 'switched off');
    if (this.o.health && !this.o.health.mayFetch(source)) throw new OpenUnavailable(source, this.o.health.state(source) === 'hidden' ? 'hidden' : 'backing off');
  }
  /** a value kept for `ttl`, loaded through `load` (which should use text / json / buffer below). Health is recorded around the load. */
  async load<T>(source: string, key: string, ttl: TtlClass | number, load: () => Promise<T>): Promise<Loaded<T>> {
    this.gate(source);
    const ms = typeof ttl === 'number' ? ttl : TTL_CLASS[ttl];
    const run = async (): Promise<T> => {
      try { const v = await load(); this.o.health?.success(source); return v; }
      catch (e) { this.o.health?.failure(source, e, (e as Error)?.name === 'ShapeError'); throw e; }
    };
    if (this.o.disk) return this.o.disk.get(`open:${key}`, ms, run).then((r) => ({ value: r.value, stale: r.stale, at: r.at }));
    const hit = this.mem.get(key);
    if (hit && this.now() - hit.at < ms) return { value: hit.v as T, stale: false, at: hit.at };
    try { const v = await run(); this.mem.set(key, { at: this.now(), v }); return { value: v, stale: false, at: this.now() }; }
    catch (e) { if (hit) return { value: hit.v as T, stale: true, at: hit.at }; throw e; }
  }
  async text(url: string, timeoutMs = 15_000): Promise<string> { return (await this.get_(url, { timeoutMs })).text(); }
  async json<T = any>(url: string, timeoutMs = 12_000): Promise<T> { return (await this.get_(url, { timeoutMs })).json() as Promise<T>; }
  async buffer(url: string, timeoutMs = 60_000): Promise<Buffer> { return Buffer.from(await (await this.get_(url, { timeoutMs, headers: { accept: '*/*' } })).arrayBuffer()); }
}

/** the shape of an upstream answer is not what the module reads: counts as a "shape" failure for the health state (two in a row hide the module) */
export class ShapeError extends Error { override name = 'ShapeError'; }

export interface OpenAnswer<T> { kind: string; available: true; source: string; credit: string; stale?: boolean; asOf: number; data: T }
export const answer = <T>(kind: string, source: string, credit: string, r: Loaded<T>): OpenAnswer<T> => ({ kind, available: true, source, credit, ...(r.stale ? { stale: true } : {}), asOf: r.at, data: r.value });

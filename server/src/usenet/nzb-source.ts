// Where the prober gets a blocklisted release's NZB from. Each strategy is its own function and returns the NZB text or null:
//   1. history-url    the arr's own "grabbed" history record for this release (data.downloadUrl / data.guid when they are download links)
//   2. prowlarr-search Prowlarr's /api/v1/search for the release title, matched by guid, else title + size, then its download proxy URL
//   3. arr-release    the arr's interactive search (/api/v3/release?episodeId= | movieId=), matched by title + size. Costs an indexer
//                     query, so it is the last resort.
// The Prowlarr API key is only ever sent to the Prowlarr origin (and dropped on a cross-origin redirect). A download is accepted
// only when it parses as an NZB.
import type { ArrEndpoint } from '../arr/arrstatus';
import { arrCall } from '../arr/arrhttp';
import type { BlocklistArr, BlocklistEntry } from '../pipeline/blocklist-audit';
import { sharedIndexerBudget } from '../pipeline/indexer-budget';
import { parseNzb, type Nzb } from './nzb';

export interface ProwlarrEndpoint {
  url: string;
  apiKey: string;
}

export interface NzbCtx {
  entry: BlocklistEntry;
  arr: BlocklistArr;
  fetchImpl: typeof fetch;
  prowlarr?: ProwlarrEndpoint;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

/**
 * Every search or NZB download that reaches an indexer (through Prowlarr or the arr) costs API quota, and NZBgeek disables a key
 * that is asked too much (2026-11-02: ~800 searches an hour from the availability checks plus a full blocklist audit and the indexer
 * was backed off for 24 h, so nothing could be fetched). The audit therefore has its own small daily allowance, shared by the whole process.
 */
export class IndexerBudget {
  private stamps: number[] = [];
  constructor(private perDay: () => number = () => envInt('BLOCKLIST_INDEXER_DAILY', 60), private now: () => number = Date.now) {}
  /** true and counted if `n` more indexer requests fit in the last 24 h */
  take(n = 1): boolean {
    const cut = this.now() - 86_400_000;
    while (this.stamps.length && this.stamps[0]! < cut) this.stamps.shift();
    if (this.stamps.length + n > this.perDay()) return false;
    for (let i = 0; i < n; i++) this.stamps.push(this.now());
    return true;
  }
  get used(): number {
    return this.stamps.length;
  }
}
const envInt = (k: string, d: number): number => (Number(process.env[k]) >= 0 && process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
export const indexerBudget = new IndexerBudget();
/** an NZB grab / search for the prober: must fit this module's own small allowance AND the process-wide shared budget (indexer-budget.ts) */
export function takeProbeBudget(n: number): boolean {
  const shared = sharedIndexerBudget();
  if (!shared.peek('prober', n).ok) return false;
  if (!indexerBudget.take(n)) return false;
  return shared.take('prober', n).ok;
}

export interface NzbStrategy {
  name: string;
  run(ctx: NzbCtx): Promise<string | null>;
}

export interface NzbFound {
  xml: string;
  nzb: Nzb;
  strategy: string;
}
export interface NzbNotFound {
  tried: { strategy: string; outcome: string }[];
}

const norm = (s: string | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
export const sameTitle = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && norm(a) === norm(b);
const origin = (u: string): string => {
  try {
    return new URL(u).origin;
  } catch {
    return '';
  }
};

/**
 * The arrs hand out Prowlarr's download links under the address THEY know it by (http://prowlarr:9696/1/download?..., a name that exists only
 * on their own Docker network). From here that is ENOTFOUND, so every release found by the arr's search went unchecked (9 Dec). Such a link is
 * asked at the configured Prowlarr instead. Only a Prowlarr proxy link on a bare container name moves; an indexer's own URL stays as it is.
 */
export function reachableUrl(url: string, prowlarr?: ProwlarrEndpoint): string {
  const base = prowlarr ? origin(prowlarr.url) : '';
  if (!base || origin(url) === base) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const containerName = /^[a-z0-9_-]*[a-z_][a-z0-9_-]*$/i.test(u.hostname);
  if (!containerName || !/\/\d+\/download$/.test(u.pathname) || !u.searchParams.has('link')) return url;
  return `${base}${u.pathname}${u.search}`;
}

/** GET text; the Prowlarr key goes only to Prowlarr's own origin; redirects are followed by hand so it never leaks */
export async function fetchText(ctx: Pick<NzbCtx, 'fetchImpl' | 'prowlarr'>, url: string, timeoutMs = 30_000): Promise<string> {
  let cur = reachableUrl(url, ctx.prowlarr);
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:\/\//i.test(cur)) throw new Error('refusing a non-http(s) URL');
    const headers: Record<string, string> = { accept: 'application/x-nzb, application/xml, */*' };
    if (ctx.prowlarr && origin(cur) === origin(ctx.prowlarr.url)) headers['X-Api-Key'] = ctx.prowlarr.apiKey;
    const r = await ctx.fetchImpl(cur, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) throw new Error(`HTTP ${r.status} without location`);
      cur = new URL(loc, cur).toString();
      continue;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  }
  throw new Error('too many redirects');
}

interface GrabData {
  guid?: string;
  indexer?: string;
  nzbInfoUrl?: string;
  downloadUrl?: string;
  size?: string | number;
}

/** the "grabbed" history record of this very release (title match), with its data bag */
export async function grabbedData(ctx: NzbCtx): Promise<GrabData | null> {
  const { entry, arr, fetchImpl } = ctx;
  let rows: { eventType?: string; sourceTitle?: string; data?: GrabData }[] = [];
  if (arr.kind === 'sonarr') {
    for (const id of (entry.episodeIds ?? []).slice(0, 3)) {
      const h = await arrCall<{ records?: typeof rows }>(fetchImpl, arr.e as ArrEndpoint, 'GET', '/api/v3/history', { page: 1, pageSize: 50, episodeId: id, sortKey: 'date', sortDirection: 'descending' });
      rows = rows.concat(h.records ?? []);
    }
  } else if (entry.movieId) {
    const h = await arrCall<typeof rows>(fetchImpl, arr.e, 'GET', '/api/v3/history/movie', { movieId: entry.movieId });
    rows = Array.isArray(h) ? h : [];
  }
  return rows.find((r) => r.eventType === 'grabbed' && sameTitle(r.sourceTitle, entry.sourceTitle))?.data ?? null;
}

const looksLikeDownload = (u: string | undefined): u is string => !!u && /^https?:\/\//i.test(u) && /download|getnzb|\.nzb|[?&]t=get|[?&]link=/i.test(u);

export const historyUrlStrategy: NzbStrategy = {
  name: 'history-url',
  async run(ctx) {
    const d = await grabbedData(ctx);
    if (!d) return null;
    for (const u of [d.downloadUrl, d.guid, d.nzbInfoUrl]) {
      if (!looksLikeDownload(u)) continue;
      if (!takeProbeBudget(1)) throw new Error('indexer request allowance for today is spent (BLOCKLIST_INDEXER_DAILY / INDEXER_DAILY_TOTAL)');
      try {
        const xml = await fetchText(ctx, u);
        parseNzb(xml);
        return xml;
      } catch {
        /* next candidate */
      }
    }
    return null;
  },
};

interface SearchRow {
  title?: string;
  guid?: string;
  size?: number;
  downloadUrl?: string;
  indexer?: string;
  protocol?: string;
}

/** pure: the best row for this release. guid wins; otherwise title AND size (when the size is known) */
export function matchRelease(rows: SearchRow[], title: string, o: { guid?: string; size?: number; indexer?: string }): SearchRow | null {
  const usenet = rows.filter((r) => r.downloadUrl && (!r.protocol || r.protocol === 'usenet'));
  if (o.guid) {
    const g = usenet.find((r) => r.guid === o.guid);
    if (g) return g;
  }
  const byTitle = usenet.filter((r) => sameTitle(r.title, title));
  const sized = o.size ? byTitle.filter((r) => r.size === o.size) : byTitle;
  if (o.size && !sized.length) return null; // same title, different size = a different upload: not this release
  const pick = (o.indexer ? sized.find((r) => norm(r.indexer) === norm(o.indexer)) : undefined) ?? sized[0];
  return pick ?? null;
}

export const prowlarrSearchStrategy: NzbStrategy = {
  name: 'prowlarr-search',
  async run(ctx) {
    if (!ctx.prowlarr || !ctx.entry.sourceTitle) return null;
    const d = await grabbedData(ctx).catch(() => null);
    const size = d?.size !== undefined ? Number(d.size) : undefined;
    if (!takeProbeBudget(2)) throw new Error('indexer request allowance for today is spent (BLOCKLIST_INDEXER_DAILY / INDEXER_DAILY_TOTAL)');
    const url = `${ctx.prowlarr.url.replace(/\/$/, '')}/api/v1/search?${new URLSearchParams({ query: ctx.entry.sourceTitle, type: 'search', limit: '100' })}`;
    const rows = JSON.parse(await fetchText(ctx, url)) as SearchRow[];
    const m = matchRelease(Array.isArray(rows) ? rows : [], ctx.entry.sourceTitle, { guid: d?.guid, size: size && Number.isFinite(size) ? size : undefined, indexer: ctx.entry.indexer });
    if (!m?.downloadUrl) return null;
    const xml = await fetchText(ctx, m.downloadUrl);
    parseNzb(xml);
    return xml;
  },
};

export const arrReleaseStrategy: NzbStrategy = {
  name: 'arr-release',
  async run(ctx) {
    const { entry, arr, fetchImpl } = ctx;
    if (!entry.sourceTitle) return null;
    const q = arr.kind === 'sonarr' ? (entry.episodeIds?.[0] ? { episodeId: entry.episodeIds[0] } : null) : entry.movieId ? { movieId: entry.movieId } : null;
    if (!q) return null;
    const d = await grabbedData(ctx).catch(() => null);
    const size = d?.size !== undefined ? Number(d.size) : undefined;
    if (!takeProbeBudget(3)) throw new Error('indexer request allowance for today is spent (BLOCKLIST_INDEXER_DAILY / INDEXER_DAILY_TOTAL)');
    const rows = await arrCall<SearchRow[]>(fetchImpl, arr.e, 'GET', '/api/v3/release', q, undefined, 90_000);
    const m = matchRelease(Array.isArray(rows) ? rows : [], entry.sourceTitle, { guid: d?.guid, size: size && Number.isFinite(size) ? size : undefined, indexer: entry.indexer });
    if (!m?.downloadUrl) return null;
    const xml = await fetchText(ctx, m.downloadUrl);
    parseNzb(xml);
    return xml;
  },
};

export const DEFAULT_STRATEGIES: NzbStrategy[] = [historyUrlStrategy, prowlarrSearchStrategy, arrReleaseStrategy];

/** first strategy that yields a parsable NZB wins; errors and misses are recorded, never thrown */
export async function obtainNzb(ctx: NzbCtx, strategies: NzbStrategy[] = DEFAULT_STRATEGIES): Promise<NzbFound | NzbNotFound> {
  const tried: NzbNotFound['tried'] = [];
  for (const s of strategies) {
    try {
      const xml = await s.run(ctx);
      if (!xml) {
        tried.push({ strategy: s.name, outcome: 'no match' });
        continue;
      }
      return { xml, nzb: parseNzb(xml), strategy: s.name };
    } catch (e) {
      tried.push({ strategy: s.name, outcome: `error: ${String((e as Error).message).slice(0, 120)}` });
    }
  }
  return { tried };
}

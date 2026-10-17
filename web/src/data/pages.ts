// Round 9: page-data cache (stale-while-revalidate) so switching tabs and Back render at once.
//
// Every page that loads data through useData(fn, deps, key) shares this cache. A page seen in the last few seconds
// renders from it immediately with no request; an older entry renders at once and is refreshed in the background
// (the page only re-renders if the answer changed). A focus dwell on a sidebar / tab item fills the entry before Enter
// (prefetchPage). Keys are scoped to the profile, and a `bump()` (My List, playback, ratings…) marks every entry stale.
import type { CinemaSource, TitleKind, TitleSummary } from '../../../shared/types';

/** marks an answer the BFF flagged `x-evsiu-partial: 1` (built within its budget, not complete yet) */
export const PARTIAL = '__evsiuPartial';
export const isPartial = (d: unknown): boolean => !!d && typeof d === 'object' && (d as Record<string, unknown>)[PARTIAL] === true;
export const PARTIAL_REFETCH_MS = 2000;

/** fresh window: no request at all when a page is re-opened within this time (and nothing was bumped); after it the
 * cached page still renders at once and is refreshed in the background (Up Next, availability change on the NAS) */
export const FRESH_MS = 5_000;
const MAX = 40;

interface Entry {
  data?: unknown;
  at: number;
  v: number;
  inflight?: Promise<unknown>;
}

const cache = new Map<string, Entry>();
let scope = '';
let version = 0;

/** AppProvider keeps the scope (profile) and the app's data version here */
export function setPageScope(profileId: string | undefined, v: number): void {
  scope = profileId ?? '';
  version = v;
}

const full = (key: string) => `${scope}|${key}`;

export function peekPage<T>(key: string): { data: T; fresh: boolean } | undefined {
  const e = cache.get(full(key));
  if (!e || e.data === undefined) return undefined;
  return { data: e.data as T, fresh: e.v === version && Date.now() - e.at < FRESH_MS && !isPartial(e.data) };
}

/** fetch (deduped while in flight) and remember the answer */
export function loadPage<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const k = full(key);
  let e = cache.get(k);
  if (e?.inflight && e.v === version) return e.inflight as Promise<T>;
  if (!e) {
    e = { at: 0, v: version };
    cache.set(k, e);
    if (cache.size > MAX) cache.delete(cache.keys().next().value as string);
  }
  const entry = e;
  const v = version;
  const p = fn().then(
    (data) => {
      entry.data = data;
      entry.at = Date.now();
      entry.v = v;
      if (entry.inflight === p) entry.inflight = undefined;
      return data;
    },
    (err) => {
      if (entry.inflight === p) entry.inflight = undefined;
      throw err;
    },
  );
  entry.inflight = p;
  entry.v = v;
  return p;
}

/** structural equality of two answers (only run when a background refresh comes back) */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

// ---- what each top-level page loads (shared by the pages and the sidebar / tab-bar prefetch) ----
export const pageKeys = {
  home: () => 'home',
  kind: (kind: TitleKind) => `kind:${kind}`,
  service: (id: string) => `svc:${id}`,
  mylist: () => 'mylist',
  sports: () => 'sports',
  title: (kind: TitleKind, id: string) => `title:${kind}:${id}`,
};

/** route chunk + data for a path, started on a short focus / hover dwell so Enter finds both in hand */
const chunkFor: Record<string, () => Promise<unknown>> = {};
export function registerChunk(prefix: string, load: () => Promise<unknown>): void {
  chunkFor[prefix] = load;
}

/** start loading the code for a path (no data) */
export function warmChunk(path: string): void {
  for (const [prefix, load] of Object.entries(chunkFor)) if (path === prefix || (prefix !== '/' && prefix.endsWith('/') && path.startsWith(prefix)) || path.startsWith(prefix + '?')) void load().catch(() => {});
}

/** title summaries seen on cards: the title page draws its hero from one at once while the details load */
const peeks = new Map<string, TitleSummary>();
export function noteTitle(t: TitleSummary): void {
  const k = `${t.kind}:${t.id}`;
  if (peeks.get(k) === t) return;
  peeks.delete(k);
  peeks.set(k, t);
  if (peeks.size > 200) peeks.delete(peeks.keys().next().value as string);
}
export function peekTitle(kind: TitleKind, id: string): TitleSummary | undefined {
  return peeks.get(`${kind}:${id}`);
}

let dwell: ReturnType<typeof setTimeout> | undefined;
export function prefetchPage(source: CinemaSource, path: string, ms = 140): void {
  clearTimeout(dwell);
  dwell = setTimeout(() => {
    warmChunk(path);
    const hit = (key: string, fn: () => Promise<unknown>) => {
      const p = peekPage(key);
      if (!p || !p.fresh) void loadPage(key, fn).catch(() => {});
    };
    if (path === '/') hit(pageKeys.home(), () => source.getHome());
    else if (path === '/movies') hit(pageKeys.kind('movie'), () => source.getKindHome('movie'));
    else if (path === '/shows') hit(pageKeys.kind('show'), () => source.getKindHome('show'));
    else if (path === '/mylist') hit(pageKeys.mylist(), () => source.getMyList());
    else if (path === '/sports') hit(pageKeys.sports(), () => source.getSports());
    else if (path.startsWith('/service/')) {
      const id = path.slice('/service/'.length);
      hit(pageKeys.service(id), () => source.getService(id));
    }
  }, ms);
}

export function cancelPagePrefetch(): void {
  clearTimeout(dwell);
}

/** an answer fetched elsewhere (the title dwell prefetch) becomes a cache entry, so the page renders it at once */
export function rememberPage(key: string, data: unknown): void {
  const k = full(key);
  const e = cache.get(k) ?? { at: 0, v: version };
  e.data = data;
  e.at = Date.now();
  e.v = version;
  cache.set(k, e);
  if (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}

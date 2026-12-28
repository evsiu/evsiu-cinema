// Round 9: page-data cache (stale-while-revalidate) so switching tabs and Back render at once.
//
// Every page that loads data through useData(fn, deps, key) shares this cache. A page seen in the last few seconds
// renders from it immediately with no request; an older entry renders at once and is refreshed in the background
// (the page only re-renders if the answer changed). A focus dwell on a sidebar / tab item fills the entry before Enter
// (prefetchPage). Keys are scoped to the profile, and a `bump()` (My List, playback, ratings…) marks every entry stale.
import type { CinemaSource, TitleKind, TitleSummary } from '../../../shared/types';
import { load } from './store';
import { quietly } from './sheets';
import { savingData } from '../app/netinfo';
import { noteFromCache } from '../app/perfmetrics';

/** marks an answer the BFF flagged `x-evsiu-partial: 1` (built within its budget, not complete yet) */
export const PARTIAL = '__evsiuPartial';
export const isPartial = (d: unknown): boolean => !!d && typeof d === 'object' && (d as Record<string, unknown>)[PARTIAL] === true;
export const PARTIAL_REFETCH_MS = 2000;

/** fresh window: no request at all when a page is re-opened within this time (and nothing was bumped); after it the
 * cached page still renders at once and is refreshed in the background (Up Next, availability change on the NAS) */
const FRESH_MS = 5_000;
const MAX = 40;

interface Entry {
  data?: unknown;
  at: number;
  v: number;
  inflight?: Promise<unknown>;
}

const cache = new Map<string, Entry>();
let scope = '';

// ---- batch 9: the last good answer of the big landing pages survives a restart of the app ----
// A cold launch used to show skeletons until the BFF answered (Home: 0.2 s warm LAN, 1.4-2.4 s cold, several seconds on a Fire Stick's CPU
// parsing 230 KB of JSON). Now the previous Home / Movies / Shows renders at once from localStorage and is revalidated behind it (the page
// only re-renders what changed). Scoped per profile (a Kids profile never sees another profile's rows), never partial, never huge.
const PERSIST_KEYS = /^(home|kind:movie|kind:show)$/;
const PERSIST_PREFIX = 'pg.';
const PERSIST_MAX_CHARS = 900_000;
const PERSIST_MAX_ENTRIES = 8;
const persistedRead = (key: string): unknown => {
  if (!scope || !PERSIST_KEYS.test(key)) return undefined;
  const raw = load<{ at: number; data: unknown } | null>(PERSIST_PREFIX + scope + '|' + key, null);
  // a week old is older than the library's rows are worth showing as the first frame
  return raw && Date.now() - raw.at < 7 * 24 * 3600_000 ? raw.data : undefined;
};
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persistQueue = new Map<string, { key: string; data: unknown }>();
function persistLater(key: string, data: unknown): void {
  if (!scope || !PERSIST_KEYS.test(key) || isPartial(data)) return;
  persistQueue.set(PERSIST_PREFIX + scope + '|' + key, { key, data });
  clearTimeout(persistTimer);
  // JSON.stringify of a 230 KB page is ~5 ms on a desktop and ~30 ms on a Fire Stick: do it when the page is idle, never in the render
  persistTimer = setTimeout(() => {
    const ric = (globalThis as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    const run = () => {
      for (const [k, v] of persistQueue) {
        try {
          const text = JSON.stringify({ at: Date.now(), data: v.data });
          if (text.length <= PERSIST_MAX_CHARS) globalThis.localStorage?.setItem('evsiu.cinema.' + k, text);
        } catch {
          /* quota or no storage: the in-memory cache still works */
        }
      }
      persistQueue.clear();
      prunePersisted();
    };
    if (ric) ric(run, { timeout: 5000 });
    else run();
  }, 1500);
}
function prunePersisted(): void {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    const keys: { k: string; at: number }[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i) ?? '';
      if (!k.startsWith('evsiu.cinema.' + PERSIST_PREFIX)) continue;
      let at = 0;
      try {
        at = (JSON.parse(ls.getItem(k) ?? '{}') as { at?: number }).at ?? 0;
      } catch {
        /* unreadable: oldest */
      }
      keys.push({ k, at });
    }
    keys.sort((a, b) => b.at - a.at);
    for (const x of keys.slice(PERSIST_MAX_ENTRIES)) ls.removeItem(x.k);
  } catch {
    /* ignore */
  }
}
/** sign-out: nothing of this device's pages stays behind */
export function clearPersistedPages(): void {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return;
    const drop: string[] = [];
    for (let i = 0; i < ls.length; i++) if (/^evsiu\.cinema\.(pg\.|hero\.)/.test(ls.key(i) ?? '')) drop.push(ls.key(i)!);
    drop.forEach((k) => ls.removeItem(k));
  } catch {
    /* ignore */
  }
}
let version = 0;

/** AppProvider keeps the scope (profile) and the app's data version here */
export function setPageScope(profileId: string | undefined, v: number): void {
  scope = profileId ?? '';
  version = v;
}

const full = (key: string) => `${scope}|${key}`;

export function peekPage<T>(key: string): { data: T; fresh: boolean } | undefined {
  const e = cache.get(full(key));
  if (!e || e.data === undefined) {
    // first look since launch: the last good answer from the previous run (never "fresh": it is revalidated at once)
    if (!e) {
      const old = persistedRead(key);
      if (old !== undefined) {
        cache.set(full(key), { data: old, at: 0, v: -1 });
        noteFromCache();
        return { data: old as T, fresh: false };
      }
    }
    return undefined;
  }
  // a refetch in flight (loadPage stamps the new version on the entry before its answer arrives) means the data held is the old answer:
  // a second reader of the same key in the same commit (Recordings + the Live dock after a bump) must wait for it, not keep the old one
  return { data: e.data as T, fresh: e.v === version && !e.inflight && Date.now() - e.at < FRESH_MS && !isPartial(e.data) };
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
      persistLater(key, data);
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

const chunkMatches = (prefix: string, path: string): boolean => path === prefix || (prefix !== '/' && prefix.endsWith('/') && path.startsWith(prefix)) || path.startsWith(prefix + '?');
/** route chunks known to be loaded (their import resolved once) */
const chunkLoaded = new Set<string>();
function loadChunk(prefix: string): Promise<unknown> {
  return chunkFor[prefix]().then(() => void chunkLoaded.add(prefix));
}

/** start loading the code for a path (no data); `now`: it is being opened */
export function warmChunk(path: string, now = false): void {
  for (const prefix of Object.keys(chunkFor)) if (chunkMatches(prefix, path)) void (now ? loadChunk(prefix) : quietly(() => loadChunk(prefix))).catch(() => {});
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
/** the cached page answer a top-level path draws from, and how to fetch it (null: the path has none) */
function pageData(source: CinemaSource, path: string): [string, () => Promise<unknown>] | null {
  if (path === '/') return [pageKeys.home(), () => source.getHome()];
  if (path === '/movies') return [pageKeys.kind('movie'), () => source.getKindHome('movie')];
  if (path === '/shows') return [pageKeys.kind('show'), () => source.getKindHome('show')];
  if (path === '/mylist') return [pageKeys.mylist(), () => source.getMyList()];
  if (path === '/sports') return [pageKeys.sports(), () => source.getSports()];
  // Live draws from the 24 h guide once it has it, else the quick 6 h one (pages/live.tsx)
  if (path === '/live') return peekPage('live:guide') ? ['live:guide', () => source.getLiveGuide({ hours: 24 })] : ['live:guide:6', () => source.getLiveGuide({ hours: 6 })];
  if (path.startsWith('/service/')) {
    const id = path.slice('/service/'.length);
    return [pageKeys.service(id), () => source.getService(id)];
  }
  return null;
}

/** a tab nobody has opened yet: its code, its first answer, its big picture (`art`: not on a TV, which gets it when the ring rests on the tab) and what its page reads besides (Sports: today's boards) */
export function tabAhead(source: CinemaSource, path: string, ctx: PrepCtx = {}, art = true): void {
  // (a few tens of KB a tab; not for someone who asked the browser to save data)
  const saving = savingData();
  const d = pageData(source, path);
  if (d && !peekPage(d[0]) && !saving) void loadPage(d[0], d[1]).then((x) => art && topArt?.(x, true), () => {});
  for (const prefix of Object.keys(chunkFor)) if (chunkMatches(prefix, path)) void quietly(() => loadChunk(prefix)).then(() => (saving ? null : extraPrep[path]?.(source, ctx)), () => {}).catch(() => {});
}

export function prefetchPage(source: CinemaSource, path: string, ms = 140): void {
  clearTimeout(dwell);
  dwell = setTimeout(() => {
    warmChunk(path);
    const d = pageData(source, path);
    if (!d) return;
    const p = peekPage(d[0]);
    if (p) void topArt?.(p.data);
    if (!p || !p.fresh) void loadPage(d[0], d[1]).then((x) => void topArt?.(x), () => {});
  }, ms);
}

// ---- what a press will ask for, asked before the press is finished (27 Dec 2026) ----
// Tabs and title cards did this; a studio tile, a genre, a person, a collection, a league or a game started everything after the press: its code,
// then its answers, on a page of grey boxes. A control that says where it leads (Focusable `to`) now starts both when a remote or a mouse rests on
// it, or at the latest when a finger or a button goes down, 0.1 s before the press counts.

/** the reads a page makes when it opens, registered by the page's own chunk: the same source calls, with the rest of the path. What they
 *  answer is kept by the source for a moment and handed to the page (CinemaSource.ahead) */
const aheads: Record<string, (source: CinemaSource, rest: string) => void> = {};
export function registerAhead(prefix: string, fn: (source: CinemaSource, rest: string) => void): void {
  aheads[prefix] = fn;
}
let aheadSource: CinemaSource | null = null;
export function setAheadSource(s: CinemaSource | null): void {
  aheadSource = s;
}
/** paths got ready, and when: resting on the same tile again asks for nothing */
const aheadAt = new Map<string, number>();
const AHEAD_AGAIN_MS = 15_000;
let resting: ReturnType<typeof setTimeout> | undefined;

function getReady(path: string, now: boolean): void {
  const source = aheadSource;
  if (!source || Date.now() - (aheadAt.get(path) ?? 0) < AHEAD_AGAIN_MS) return;
  aheadAt.set(path, Date.now());
  if (aheadAt.size > 60) aheadAt.delete(aheadAt.keys().next().value as string);
  const top = pageData(source, path);
  if (top && !peekPage(top[0])) void loadPage(top[0], top[1]).catch(() => {});
  const chunks = Object.keys(chunkFor).filter((prefix) => chunkMatches(prefix, path) && !chunkLoaded.has(prefix)).map((prefix) => (now ? loadChunk(prefix) : quietly(() => loadChunk(prefix))));
  void Promise.all(chunks).then(() => {
    const prefix = Object.keys(aheads).find((x) => path.startsWith(x));
    if (prefix) source.ahead?.(() => aheads[prefix]!(source, path.slice(prefix.length).split('?')[0]!));
  }, () => {});
}

/** a control that leads to `path` is rested on (`ms`), or pressed (0) */
export function aheadOf(path: string, ms: number): () => void {
  clearTimeout(resting);
  if (!ms) getReady(path, true);
  else resting = setTimeout(() => getReady(path, false), ms);
  return () => clearTimeout(resting);
}

/** set by the hero (components/Hero.tsx): fetches and decodes the big picture and logo a page's answer will open with. A page used to ask for them
 *  once it was drawn, with the screen held still until they were in (24 Dec 2026) */
let topArt: ((data: unknown, later?: boolean) => Promise<unknown> | null) | null = null;
export function registerTopArt(fn: (data: unknown, later?: boolean) => Promise<unknown> | null): void {
  topArt = fn;
}

/**
 * A page switch is about to happen (nav/pageFade.ts): what the new page still needs before it can draw its real content at once, its
 * route code and, for a top-level page, its first answer. Resolves when both are in (errors count as done: the page shows its own
 * error); null when nothing is missing. An answer already cached, even stale, draws at once; the page refreshes it itself once on screen
 * (refreshing it here as well brought the new answer in mid-fade: Home re-drew under the fade and showed one blank frame on a TV).
 */
/** what a page needs besides its first answer to draw without a loading state, registered by the page's own chunk (Sports: today's
 *  scoreboards across the leagues it shows). Same cache keys as the page's own reads, so the page finds them in hand. */
export interface PrepCtx {
  favoriteTeams?: string[];
}
const extraPrep: Record<string, (source: CinemaSource, ctx: PrepCtx) => Promise<unknown> | null> = {};
export function registerPagePrep(path: string, fn: (source: CinemaSource, ctx: PrepCtx) => Promise<unknown> | null): void {
  extraPrep[path] = fn;
}

export function readyPage(source: CinemaSource, path: string, ctx: PrepCtx = {}): Promise<unknown> | null {
  const chunks: Promise<unknown>[] = [];
  for (const prefix of Object.keys(chunkFor)) if (chunkMatches(prefix, path) && !chunkLoaded.has(prefix)) chunks.push(loadChunk(prefix).catch(() => {}));
  const waits: Promise<unknown>[] = [];
  const d = pageData(source, path);
  if (d) {
    const p = peekPage(d[0]);
    const art = p ? topArt?.(p.data) : loadPage(d[0], d[1]).then((x) => topArt?.(x)).catch(() => {});
    if (art) waits.push(art);
  }
  // the page's own extra reads are known once its code is in (it registers them as it loads)
  const extra = () => extraPrep[path]?.(source, ctx)?.catch(() => {}) ?? null;
  if (chunks.length) waits.push(Promise.all(chunks).then(extra));
  else {
    const x = extra();
    if (x) waits.push(x);
  }
  return waits.length ? Promise.all(waits) : null;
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

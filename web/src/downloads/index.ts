// The app-wide download engine (one per page load), plus the helpers the UI shares.
import type { CinemaSource as Source } from '../../../shared/types';
import { DownloadEngine } from './engine';
import { CacheFiles, IdbMeta, MemoryFiles } from './store';
import { nativeDownloads } from '../native/downloads';
import { DownloadQueue, type QueueItem } from './queue';
import { SHELL_CACHE } from '../app/updateCheck';
import { boxModel } from '../app/deviceModel';

let engine: DownloadEngine | null = null;
let forSource: Source | null = null;

/** browsers: Cache API + a service worker (secure pages only); the TV app ("dl:1"): its own download store */
export const supportsDownloads = (source: Source): boolean =>
  !!source.downloadApi && typeof indexedDB !== 'undefined' && (!!nativeDownloads() || (typeof caches !== 'undefined' && 'serviceWorker' in navigator));

/** the service worker serves /_dl/ files; it is registered once Downloads are used (and on every later start, so offline boot works) */
export function ensureServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http') || !window.isSecureContext) return Promise.resolve();
  try {
    localStorage.setItem('evsiu.sw', '1');
  } catch {
    /* private mode */
  }
  return navigator.serviceWorker
    .register(new URL('sw.js', new URL(import.meta.env.BASE_URL === './' ? '/' : import.meta.env.BASE_URL, location.origin)).href)
    .then(() => Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 4000))]))
    .then(() => precacheShell())
    .catch(() => undefined);
}

/** Offline start needs the app's scripts in the worker's cache: copy what this page already loaded and pull in the chunks
 *  the offline player needs (hls.js, the Downloads page, the offline screen). */
async function precacheShell(): Promise<void> {
  try {
    // first, so the copy below has them too: on the first save the worker may not be in charge of this page yet. OfflineApp was missing (24 Dec
    // 2026): with Wi-Fi on and the server out of reach the page said "Reconnecting" and never showed what was saved
    await Promise.all([import('hls.js'), import('../pages/downloads'), import('./ui'), import('./OfflineApp')].map((p) => p.catch(() => undefined)));
    const c = await caches.open(SHELL_CACHE);
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => new URL(u).origin === location.origin && /\/(assets|avatars)\//.test(u));
    await Promise.all(urls.map((u) => c.match(u).then(async (hit) => { if (!hit) await c.add(u).catch(() => undefined); })));
  } catch {
    /* best effort */
  }
}

export function getEngine(source: Source): DownloadEngine {
  if (engine && forSource === source) return engine;
  forSource = source;
  void ensureServiceWorker();
  const api = source.downloadApi!();
  const get = async (u: string, signal?: AbortSignal) => {
    const r = await fetch(u, { signal, cache: 'no-store' });
    if (!r.ok) throw Object.assign(new Error(`${r.status} on ${new URL(u, location.href).pathname.split('/').pop()}`), { status: r.status });
    return r;
  };
  // a piece that hangs (a sleeping laptop, a connection that died without saying so) is given up and asked again
  const read = async <T,>(u: string, signal: AbortSignal | undefined, body: (r: Response) => Promise<T>): Promise<T> => {
    const ac = new AbortController();
    const stop = () => ac.abort();
    let late = false;
    const t = setTimeout(() => ((late = true), stop()), PIECE_TIMEOUT_MS);
    if (signal?.aborted) stop();
    signal?.addEventListener('abort', stop);
    try {
      return await body(await get(u, ac.signal));
    } catch (e) {
      throw late && !signal?.aborted ? Object.assign(new Error('The server took too long'), { name: 'TimeoutError' }) : e;
    } finally {
      clearTimeout(t);
      signal?.removeEventListener('abort', stop);
    }
  };
  const native = nativeDownloads();
  engine = new DownloadEngine({ api, meta: new IdbMeta(), files: native ? new MemoryFiles() : new CacheFiles(), native, deviceId: deviceId() === 'web-anon' ? undefined : deviceId(), lock: tabLock, fetchText: (u, s) => read(u, s, (r) => r.text()), fetchBuf: (u, s) => read(u, s, (r) => r.arrayBuffer()) });
  return engine;
}

const PIECE_TIMEOUT_MS = 120_000;

const locks = (): LockManager | undefined => (navigator as unknown as { locks?: LockManager }).locks;
/** run `f` unless another tab is on the same copy (no Web Locks: this is taken to be the only tab) */
async function tabLock(id: string, f: () => Promise<void>): Promise<boolean> {
  const l = locks();
  let ran = false;
  const go = async () => {
    ran = true;
    await f();
  };
  if (l) await l.request(`evsiu-dl-${id}`, { ifAvailable: true }, async (got) => (got ? go() : undefined));
  else await go();
  return ran;
}

const QUEUE_KEY = 'evsiu.dlQueue';
/** this device saves titles: the keeper (keeper.ts) is started with the app from now on */
export const DOWNLOADS_USED = 'evsiu.dl';
let queue: DownloadQueue | null = null;
let queueFor: Source | null = null;
/** what still has to be saved here */
export function getQueue(source: Source): DownloadQueue {
  if (queue && queueFor === source) return queue;
  queueFor = source;
  let memory: QueueItem[] = [];
  const q = new DownloadQueue({
    engine: getEngine(source), source, deviceId: deviceId(), deviceName: deviceName(), profileId: () => source.currentProfile()?.id,
    store: {
      load: () => {
        try {
          const l = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as QueueItem[];
          return Array.isArray(l) ? l : [];
        } catch {
          return memory;
        }
      },
      save: (l) => {
        memory = l;
        try {
          if (l.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(l));
          else localStorage.removeItem(QUEUE_KEY);
        } catch {
          /* storage blocked: the list lives as long as this page */
        }
      },
    },
    exclusive: async (f) => {
      const l = locks();
      if (l) await l.request('evsiu-dl-queue', f);
      else await f();
    },
  });
  addEventListener('storage', (e) => e.key === QUEUE_KEY && queue === q && q.changed());
  return (queue = q);
}

/** a stable id for this browser/app install (one licence per title per device) */
export function deviceId(): string {
  try {
    let id = localStorage.getItem('evsiu.deviceId');
    if (!id) {
      id = `web-${crypto.randomUUID()}`;
      localStorage.setItem('evsiu.deviceId', id);
    }
    return id;
  } catch {
    return 'web-anon';
  }
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  const box = boxModel(ua);
  if (box) return box;
  const os = /AFT/.test(ua) ? 'Fire TV' : /evsiuCinemaTV/.test(ua) ? 'TV' : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'This device';
  return os;
}

export const fmtBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

const ua = (): string => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

/** a phone (small screen, little storage): Downloads start on Standard there */
export const isPhone = (): boolean => /iPhone|iPod/.test(ua()) || (/Android/.test(ua()) && /Mobile/.test(ua()));

/** iPhone / iPad in a Safari tab (not opened from the Home Screen): Safari clears a site's saved data after 7 days of
 *  Safari use without a visit, so the app suggests adding it to the Home Screen, where that never happens */
export function iosTabNotInstalled(): boolean {
  const ios = /iPhone|iPod|iPad/.test(ua()) || (/Macintosh/.test(ua()) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
  if (!ios || typeof window === 'undefined') return false;
  const standalone = (navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  return !standalone;
}

/** the storage figure the Download panel checks against: the TV app's real disk numbers, else the browser's estimate */
export async function readStorage(): Promise<{ used: number; quota: number } | null> {
  const nat = nativeDownloads()?.storage();
  if (nat && nat.total > 0) return { used: Math.max(0, nat.total - nat.free), quota: nat.total };
  try {
    const e = await (navigator as unknown as { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }).storage?.estimate?.();
    return e && e.quota ? { used: e.usage ?? 0, quota: e.quota } : null;
  } catch {
    return null;
  }
}

let persistAsked = false;
/** Ask the browser to keep this site's storage (downloads) instead of clearing it under storage pressure. No prompt in
 *  Chrome / Edge / Safari (they decide from how much the site is used); Firefox asks once, and then also lifts its
 *  10 GB limit to half the disk. */
export async function requestPersist(): Promise<boolean> {
  try {
    const st = (navigator as unknown as { storage?: { persisted?: () => Promise<boolean>; persist?: () => Promise<boolean> } }).storage;
    if (!st?.persist) return false;
    if (await st.persisted?.()) return true;
    if (persistAsked) return false;
    persistAsked = true;
    return await st.persist();
  } catch {
    return false;
  }
}

// The app-wide download engine (one per page load), plus the helpers the UI shares.
import type { CinemaSource as Source } from '../../../shared/types';
import { DownloadEngine } from './engine';
import { CacheFiles, IdbMeta } from './store';
import { SHELL_CACHE } from '../app/updateCheck';

let engine: DownloadEngine | null = null;
let forSource: Source | null = null;

export const supportsDownloads = (source: Source): boolean => typeof caches !== 'undefined' && typeof indexedDB !== 'undefined' && !!source.downloadApi && 'serviceWorker' in navigator;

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
 *  the offline player needs (hls.js, the Downloads page), which the worker caches as they pass through it. */
async function precacheShell(): Promise<void> {
  try {
    const c = await caches.open(SHELL_CACHE);
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((u) => new URL(u).origin === location.origin && /\/(assets|avatars)\//.test(u));
    await Promise.all(urls.map((u) => c.match(u).then(async (hit) => { if (!hit) await c.add(u).catch(() => undefined); })));
    await Promise.all([import('hls.js'), import('../pages/downloads'), import('./ui')].map((p) => p.catch(() => undefined)));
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
    if (!r.ok) throw new Error(`${r.status} on ${new URL(u, location.href).pathname.split('/').pop()}`);
    return r;
  };
  engine = new DownloadEngine({ api, meta: new IdbMeta(), files: new CacheFiles(), fetchText: async (u, s) => (await get(u, s)).text(), fetchBuf: async (u, s) => (await get(u, s)).arrayBuffer() });
  return engine;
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
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows PC' : 'This device';
  return os;
}

export const fmtBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

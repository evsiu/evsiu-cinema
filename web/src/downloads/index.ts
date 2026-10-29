// The app-wide download engine (one per page load), plus the helpers the UI shares.
import type { CinemaSource as Source } from '../../../shared/types';
import { DownloadEngine } from './engine';
import { CacheFiles, IdbMeta } from './store';

let engine: DownloadEngine | null = null;
let forSource: Source | null = null;

export const supportsDownloads = (source: Source): boolean => typeof caches !== 'undefined' && typeof indexedDB !== 'undefined' && !!source.downloadApi && 'serviceWorker' in navigator;

export function getEngine(source: Source): DownloadEngine {
  if (engine && forSource === source) return engine;
  forSource = source;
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

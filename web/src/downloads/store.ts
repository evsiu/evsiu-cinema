// Offline storage for downloads: a small metadata store (IndexedDB, memory fallback) and a file store (Cache API under
// /_dl/<id>/<name>, served by the service worker). Both are behind interfaces so the engine is unit tested without a browser.
import type { DownloadRecord } from '../../../shared/downloads';
import type { Track } from '../../../shared/types';

export type LocalStatus = 'queued' | 'downloading' | 'paused' | 'done' | 'error';

export interface LocalDownload {
  /** the server licence */
  rec: DownloadRecord;
  status: LocalStatus;
  /** 0..1 */
  progress: number;
  bytesDone: number;
  error?: string;
  /** why a copy is paused: the person paused it, the device ran out of space, no connection, or the app closed mid-way */
  reason?: 'user' | 'space' | 'offline' | 'interrupted';
  /** entry file inside /_dl/<id>/, or 'native' for a copy the TV app saved itself */
  entry?: string;
  /** the TV app's copy: the stream it was last cut from */
  nativeUrl?: string;
  /** subtitle tracks saved as local VTT: name inside /_dl/<id>/ */
  subs: { label: string; language: string; name: string }[];
  audio: { label: string; language: string }[];
  /** the language it was asked for in: a later fresh stream must carry the same sound */
  audioLang?: string;
  durationSec: number;
  chapters: { name: string; startSec: number }[];
  /** where playback stopped (offline, local) */
  positionSec: number;
  /** when that spot was saved here (this device's clock) or watched elsewhere (the server's) */
  positionAt?: number;
  /** a spot the server has not heard of yet */
  unsent?: { positionSec: number; at: number; creditsAtSec?: number };
  /** what the stored files were cut from: a fresh stream must match it, or its pieces do not belong with the stored ones */
  shape?: string;
  lastPlayedAt?: number;
}

export interface MetaStore {
  all(): Promise<LocalDownload[]>;
  get(id: string): Promise<LocalDownload | undefined>;
  put(d: LocalDownload): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface FileStore {
  put(id: string, name: string, body: ArrayBuffer | string, type: string): Promise<void>;
  has(id: string, name: string): Promise<boolean>;
  /** every file this copy has here, read in one go (asking for 2,000 pieces one by one takes seconds on a phone) */
  names(id: string): Promise<Set<string>>;
  removeAll(id: string): Promise<void>;
  /** the copies that have files here */
  ids?(): Promise<string[]>;
  /** bytes the browser says this origin uses (best effort) */
  usage(): Promise<{ used: number; quota: number } | null>;
}

export const dlUrl = (id: string, name: string): string => `/_dl/${encodeURIComponent(id)}/${name}`;
const DL_CACHE = 'evsiu-dl-v1';

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

export class MemoryMeta implements MetaStore {
  private m = new Map<string, LocalDownload>();
  async all() {
    return [...this.m.values()].map((d) => clone(d));
  }
  async get(id: string) {
    const d = this.m.get(id);
    return d ? clone(d) : undefined;
  }
  async put(d: LocalDownload) {
    this.m.set(d.rec.id, clone(d));
  }
  async remove(id: string) {
    this.m.delete(id);
  }
}

export class IdbMeta implements MetaStore {
  private db: Promise<IDBDatabase> | null = null;
  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((res, rej) => {
      const r = indexedDB.open('evsiu-downloads', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('d', { keyPath: 'rec.id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return this.db;
  }
  private async tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((res, rej) => {
      const r = f(db.transaction('d', mode).objectStore('d'));
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  all() {
    return this.tx('readonly', (s) => s.getAll() as IDBRequest<LocalDownload[]>);
  }
  get(id: string) {
    return this.tx('readonly', (s) => s.get(id) as IDBRequest<LocalDownload | undefined>);
  }
  async put(d: LocalDownload) {
    await this.tx('readwrite', (s) => s.put(d));
  }
  async remove(id: string) {
    await this.tx('readwrite', (s) => s.delete(id));
  }
}

export class CacheFiles implements FileStore {
  async put(id: string, name: string, body: ArrayBuffer | string, type: string) {
    const c = await caches.open(DL_CACHE);
    await c.put(dlUrl(id, name), new Response(body, { headers: { 'content-type': type, 'content-length': String(typeof body === 'string' ? new Blob([body]).size : body.byteLength) } }));
  }
  async has(id: string, name: string) {
    const c = await caches.open(DL_CACHE);
    return !!(await c.match(dlUrl(id, name)));
  }
  async names(id: string) {
    const prefix = dlUrl(id, '');
    const c = await caches.open(DL_CACHE);
    return new Set((await c.keys()).map((k) => new URL(k.url).pathname).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)));
  }
  async removeAll(id: string) {
    const c = await caches.open(DL_CACHE);
    const names = [...(await this.names(id))];
    // many at a time (a film is ~2,000 pieces), but not all at once: that would hold up everything else the browser stores
    for (let i = 0; i < names.length; i += 50) await Promise.all(names.slice(i, i + 50).map((n) => c.delete(dlUrl(id, n))));
  }
  async ids() {
    const c = await caches.open(DL_CACHE);
    return [...new Set((await c.keys()).map((k) => decodeURIComponent(new URL(k.url).pathname.split('/')[2] ?? '')).filter(Boolean))];
  }
  async usage() {
    try {
      const st = (navigator as unknown as { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }).storage;
      const e = await st?.estimate?.();
      return e ? { used: e.usage ?? 0, quota: e.quota ?? 0 } : null;
    } catch {
      return null;
    }
  }
}

export class MemoryFiles implements FileStore {
  files = new Map<string, { body: ArrayBuffer | string; type: string }>();
  async ids() {
    return [...new Set([...this.files.keys()].map((k) => k.split('/')[0]!))];
  }
  async put(id: string, name: string, body: ArrayBuffer | string, type: string) {
    this.files.set(`${id}/${name}`, { body, type });
  }
  async has(id: string, name: string) {
    return this.files.has(`${id}/${name}`);
  }
  async names(id: string) {
    return new Set([...this.files.keys()].filter((k) => k.startsWith(`${id}/`)).map((k) => k.slice(id.length + 1)));
  }
  async removeAll(id: string) {
    for (const k of [...this.files.keys()]) if (k.startsWith(`${id}/`)) this.files.delete(k);
  }
  async usage() {
    return null;
  }
}

export type { Track };

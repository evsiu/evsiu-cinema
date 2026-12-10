// The download engine: asks the server for a licence + a capped HLS session, crawls the playlists, stores every file
// locally (Cache API via FileStore), saves subtitles as local VTT, then tells the server it is complete. Resumable:
// a re-run skips files that are already stored. Local expiry is enforced here too (the service worker refuses
// expired copies; sweep() deletes them), so it works with no network.
import { estimateBytes, isExpired, policyFor, wantsRenew, type DownloadQuality, type DownloadRecord, type DownloadView } from '../../../shared/downloads';
import type { PlaybackSession } from '../../../shared/types';
import { contentTypeFor, firstVariantOnly, nameAllocator, rewritePlaylist, type Ref } from './hlsrewrite';
import type { FileStore, LocalDownload, MetaStore } from './store';

export interface StartOpts {
  titleId: string;
  episodeId?: string;
  quality: DownloadQuality;
  deviceId: string;
  deviceName: string;
  poster?: string;
  kind?: 'movie' | 'show';
  /** Settings › Downloads */
  keepDays?: number;
  afterPlayHours?: number;
}

/** the device ran out of room part-way: the copy is paused (its stored files are kept and whole) and a season stops there */
export class OutOfSpaceError extends Error {
  constructor() {
    super('This device is out of space');
    this.name = 'OutOfSpaceError';
  }
}

/** a storage write refused for lack of room (QuotaExceededError in every browser; Safari / old Firefox name it differently) */
export const isQuotaError = (e: unknown): boolean => {
  const x = e as { name?: string; code?: number; message?: string } | null;
  return !!x && (x.name === 'QuotaExceededError' || x.name === 'NS_ERROR_DOM_QUOTA_REACHED' || x.code === 22 || x.code === 1014 || /quota|no space|disk full/i.test(x.message ?? ''));
};

export interface DownloadApi {
  create(body: StartOpts): Promise<{ download: DownloadView; session: PlaybackSession; estimateBytes: number }>;
  /** a fresh stream for a copy that stopped part-way */
  session(id: string): Promise<PlaybackSession>;
  complete(id: string, bytes: number): Promise<DownloadView>;
  failed(id: string): Promise<void>;
  played(id: string): Promise<DownloadView>;
  renew(id: string): Promise<DownloadView>;
  revoke(id: string): Promise<void>;
  list(): Promise<DownloadView[]>;
}

export interface EngineDeps {
  api: DownloadApi;
  meta: MetaStore;
  files: FileStore;
  fetchText(url: string, signal?: AbortSignal): Promise<string>;
  fetchBuf(url: string, signal?: AbortSignal): Promise<ArrayBuffer>;
  now?: () => number;
  /** parallel segment fetches (default 4) */
  concurrency?: number;
  /** the TV app saves the bytes itself (native/bridge.ts nativeDownloads): no playlist crawl here, only its progress */
  native?: import('../native/bridge').NativeDl | null;
  /** how often the native progress is read (ms; default 1000) */
  pollMs?: number;
}

type Listener = () => void;

export class DownloadEngine {
  private listeners = new Set<Listener>();
  private running = new Map<string, AbortController>();
  private now: () => number;
  constructor(private d: EngineDeps) {
    this.now = d.now ?? Date.now;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  list(): Promise<LocalDownload[]> {
    return this.d.meta.all();
  }

  /** Start a new download (movie, or one episode). Resolves when it is stored (or throws). */
  async start(o: StartOpts): Promise<LocalDownload> {
    const { download, session } = await this.d.api.create(o);
    const local: LocalDownload = { rec: { keepDays: o.keepDays, afterPlayHours: o.afterPlayHours, ...download }, status: 'queued', progress: 0, bytesDone: 0, subs: [], audio: session.audioTracks.map((a) => ({ label: a.label, language: a.language })), durationSec: session.durationSec, chapters: session.chapters ?? [], positionSec: 0 };
    await this.d.meta.put(local);
    this.emit();
    await this.run(local, session);
    const out = (await this.d.meta.get(download.id)) ?? local;
    if (out.status === 'paused' && out.reason === 'space') throw new OutOfSpaceError();
    return out;
  }

  /** Carry on with a copy that stopped part-way (paused, out of space, interrupted, a failed segment): a fresh stream from the
   *  server, then only the files it does not hold yet. Throws OutOfSpaceError when there is still no room. */
  async resume(id: string): Promise<LocalDownload | undefined> {
    const l = await this.d.meta.get(id);
    if (!l || l.status === 'done' || this.running.has(id)) return l;
    await this.d.meta.put({ ...l, status: 'queued', error: undefined, reason: undefined });
    this.emit();
    // the TV app carries on from what its cache holds, with the stream it was given (a new stream would start again from nothing)
    if (this.d.native && l.nativeUrl) {
      await this.run({ ...l, status: 'queued', error: undefined, reason: undefined }, null);
      const out = await this.d.meta.get(id);
      if (out?.status === 'paused' && out.reason === 'space') throw new OutOfSpaceError();
      return out;
    }
    let session: PlaybackSession;
    try {
      session = await this.d.api.session(id);
    } catch (e) {
      await this.d.meta.put({ ...l, status: 'paused', error: (e as Error).message || 'Couldn’t reach the server', reason: 'offline' });
      this.emit();
      throw e;
    }
    await this.run({ ...l, status: 'queued', error: undefined, reason: undefined }, session);
    const out = await this.d.meta.get(id);
    if (out?.status === 'paused' && out.reason === 'space') throw new OutOfSpaceError();
    return out;
  }

  pause(id: string): void {
    this.running.get(id)?.abort();
  }

  private async run(l: LocalDownload, session: PlaybackSession | null): Promise<void> {
    const id = l.rec.id;
    const ac = new AbortController();
    this.running.set(id, ac);
    const set = async (p: Partial<LocalDownload>) => {
      Object.assign(l, p);
      await this.d.meta.put(l);
      this.emit();
    };
    try {
      await set({ status: 'downloading', error: undefined });
      if (this.d.native) {
        await this.runNative(l, session, ac.signal, set);
        return;
      }
      if (!session) throw new Error('No stream to download from');
      const n = nameAllocator();
      const texts = new Map<string, string>();
      // 1. direct files (no HLS): one big file
      if (session.protocol === 'direct') {
        const ref: Ref = { url: new URL(session.url, location.href).toString(), name: 'video.mp4', playlist: false };
        const buf = await this.d.fetchBuf(ref.url, ac.signal);
        await this.d.files.put(id, ref.name, buf, 'video/mp4');
        await set({ entry: ref.name, bytesDone: buf.byteLength, progress: 0.95 });
      } else {
        // 2. crawl playlists breadth-first; rewrite as we go
        const entryName = 'master.m3u8';
        const entryAbs = new URL(session.url, location.href).toString();
        const queue: { url: string; out: string }[] = [{ url: entryAbs, out: entryName }];
        const bin: Ref[] = [];
        let first = true;
        while (queue.length) {
          const q = queue.shift()!;
          let text = await this.d.fetchText(q.url, ac.signal);
          if (first) text = firstVariantOnly(text);
          first = false;
          const before = n.refs.length;
          const rewritten = rewritePlaylist(text, q.url, n.alloc);
          texts.set(q.out, rewritten);
          for (const r of n.refs.slice(before)) (r.playlist ? queue.push({ url: r.url, out: r.name }) : bin.push(r));
        }
        for (const [name, body] of texts) await this.d.files.put(id, name, body, contentTypeFor(name));
        // 3. segments, N at a time, skipping files already stored (resume)
        const total = bin.length || 1;
        let done = 0;
        // a resumed download keeps counting from what it had stored (the files it skips below were counted then): the size it reports
        // as complete used to be only the part fetched after the resume
        let bytes = l.bytesDone || 0;
        const conc = this.d.concurrency ?? 4;
        let i = 0;
        // one failed segment stops the other workers too (they used to keep fetching until the list ran out)
        let failure: unknown = null;
        const worker = async () => {
          while (i < bin.length && failure === null) {
            const r = bin[i++];
            if (!(await this.d.files.has(id, r.name))) {
              const buf = await this.d.fetchBuf(r.url, ac.signal);
              await this.d.files.put(id, r.name, buf, contentTypeFor(r.name));
              bytes += buf.byteLength;
              l.bytesDone = bytes; // kept on the record, so a pause / error in between saves it too
            }
            done++;
            if (done % 8 === 0 || done === total) await set({ progress: Math.min(0.95, (done / total) * 0.95), bytesDone: bytes });
          }
        };
        const guarded = () => worker().catch((e) => {
          if (failure === null) failure = e;
        });
        await Promise.all(Array.from({ length: conc }, guarded));
        if (failure !== null) throw failure;
        // never call a copy complete unless every file it plays is really there (a cleared cache, a write the browser dropped)
        for (const r of bin) if (!(await this.d.files.has(id, r.name))) throw new Error('A part of this download is missing — tap to retry');
        await set({ entry: entryName, bytesDone: bytes });
      }
      // 4. subtitles → local VTT (best effort; a missing one never fails the download)
      const subs: LocalDownload['subs'] = [];
      let k = 0;
      for (const t of session.subtitleTracks ?? []) {
        if (t.dup || !t.url || (t.format && t.format !== 'vtt')) continue;
        try {
          const text = await this.d.fetchText(new URL(t.url, location.href).toString(), ac.signal);
          const name = `sub${k++}.vtt`;
          await this.d.files.put(id, name, text, 'text/vtt');
          subs.push({ label: t.label, language: t.language, name });
        } catch {
          /* skip */
        }
      }
      await set({ subs, progress: 1, status: 'done', error: undefined, reason: undefined });
      await this.d.api.complete(id, l.bytesDone).then((v) => set({ rec: { ...l.rec, ...v } })).catch(() => undefined);
    } catch (e) {
      // paused, out of space or offline: the copy keeps every whole file it stored (a file is written in one go, never half) and
      // carries on from there; only a real fault (the server refused, a broken stream) is an error
      const aborted = (e as Error).name === 'AbortError';
      const space = isQuotaError(e);
      const offline = !aborted && !space && typeof navigator !== 'undefined' && navigator.onLine === false;
      if (aborted || space || offline) await set({ status: 'paused', error: space ? 'Not enough space on this device' : offline ? 'Waiting for a connection' : undefined, reason: space ? 'space' : offline ? 'offline' : 'user' });
      else {
        await set({ status: 'error', error: (e as Error).message || 'Download failed', reason: undefined });
        await this.d.api.failed(id).catch(() => undefined);
      }
    } finally {
      this.running.delete(id);
    }
  }

  /** the TV app's copy: hand it the stream (and subtitles), then follow its progress until it is whole */
  private async runNative(l: LocalDownload, session: PlaybackSession | null, signal: AbortSignal, set: (p: Partial<LocalDownload>) => Promise<void>): Promise<void> {
    const nat = this.d.native!;
    const id = l.rec.id;
    if (!session && l.nativeUrl) {
      const r = nat.start({ ...this.nativeCopy(l), url: l.nativeUrl, bytes: estimateBytes(l.durationSec, l.rec.quality) });
      if (r === 'space') throw Object.assign(new Error('Not enough space on this device'), { name: 'QuotaExceededError' });
    }
    if (session) {
      const url = new URL(session.url, location.href).toString();
      const subs = (session.subtitleTracks ?? []).filter((t) => !t.dup && t.url && (!t.format || t.format === 'vtt')).map((t) => ({ label: t.label, language: t.language, url: new URL(t.url!, location.href).toString() }));
      const r = nat.start({ ...this.nativeCopy(l), url, subs, bytes: estimateBytes(session.durationSec, l.rec.quality) });
      if (r === 'space') throw Object.assign(new Error('Not enough space on this device'), { name: 'QuotaExceededError' });
      if (r === 'bad') throw new Error('This TV app couldn’t start the download');
      await set({ nativeUrl: url, entry: 'native' });
    }
    const wait = this.d.pollMs ?? 1000;
    for (;;) {
      if (signal.aborted) {
        nat.pause(id);
        throw Object.assign(new Error('paused'), { name: 'AbortError' });
      }
      const st = nat.state(id);
      if (st.state === 'done') break;
      if (st.state === 'space') throw Object.assign(new Error('Not enough space on this device'), { name: 'QuotaExceededError' });
      if (st.state === 'failed' || st.state === 'missing') throw new Error(st.state === 'missing' ? 'This download is no longer on this TV' : 'Download failed');
      if (Math.abs(st.progress * 0.95 - l.progress) >= 0.01 || st.bytes !== l.bytesDone) await set({ progress: Math.min(0.95, st.progress * 0.95), bytesDone: st.bytes });
      await new Promise((r) => setTimeout(r, wait));
    }
    await set({ entry: 'native', bytesDone: nat.state(id).bytes || l.bytesDone, subs: [], progress: 1, status: 'done', error: undefined, reason: undefined });
    await this.d.api.complete(id, l.bytesDone).then((v) => set({ rec: { ...l.rec, ...v } })).catch(() => undefined);
    nat.update(this.nativeCopy(l));
  }

  /** what the TV app keeps about a copy (core/Offline.kt OfflineCopy) */
  private nativeCopy(l: LocalDownload): object {
    const r = l.rec;
    return { id: r.id, titleId: r.titleId, episodeId: r.episodeId, title: r.title, subtitle: r.subtitle, url: l.nativeUrl, durationSec: l.durationSec, expiresAt: r.expiresAt, afterPlayHours: policyFor(r).afterPlayHours, firstPlayedAt: r.firstPlayedAt, positionSec: l.positionSec };
  }

  /** The first offline Play starts the short clock; the server is told when it can be reached, the local copy shortens now. */
  async markPlayed(id: string): Promise<LocalDownload | undefined> {
    const l = await this.d.meta.get(id);
    if (!l) return;
    const t = this.now();
    if (!l.rec.firstPlayedAt) {
      l.rec = { ...l.rec, firstPlayedAt: t };
      try {
        const v = await this.d.api.played(id);
        l.rec = { ...l.rec, ...v };
      } catch {
        // offline: apply the same rule locally (the server applies it on the next sync)
        const afterPlay = policyFor(l.rec).afterPlayHours * 3_600_000;
        l.rec.expiresAt = Math.min(l.rec.expiresAt, t + afterPlay);
      }
    }
    l.lastPlayedAt = t;
    await this.d.meta.put(l);
    this.emit();
    return l;
  }

  async savePosition(id: string, positionSec: number): Promise<void> {
    const l = await this.d.meta.get(id);
    if (!l) return;
    l.positionSec = positionSec;
    await this.d.meta.put(l);
  }

  async remove(id: string): Promise<void> {
    this.running.get(id)?.abort();
    this.d.native?.remove(id);
    await this.d.files.removeAll(id);
    await this.d.meta.remove(id);
    await this.d.api.revoke(id).catch(() => undefined);
    this.emit();
  }

  /** A download that was running when the page closed cannot continue by itself: it is paused (its files are kept) and
   *  carries on from where it stopped when it is tapped. */
  async recoverInterrupted(): Promise<void> {
    for (const l of await this.d.meta.all()) {
      if ((l.status === 'downloading' || l.status === 'queued') && !this.running.has(l.rec.id)) {
        // the TV app keeps saving while the page reloads: follow it again instead of calling it paused
        if (this.d.native && l.nativeUrl && ['queued', 'downloading', 'done'].includes(this.d.native.state(l.rec.id).state)) {
          void this.run(l, null);
          continue;
        }
        l.status = 'paused';
        l.reason = 'interrupted';
        l.error = undefined;
        await this.d.meta.put(l);
      }
    }
  }

  /** Delete every copy that has ended (local clock or server revoke). Safe to call on boot, on resume and hourly. */
  async sweep(): Promise<number> {
    const t = this.now();
    let n = 0;
    for (const l of await this.d.meta.all()) {
      if (isExpired(l.rec, t)) {
        this.d.native?.remove(l.rec.id);
        await this.d.files.removeAll(l.rec.id);
        await this.d.meta.remove(l.rec.id);
        n++;
      }
    }
    if (n) this.emit();
    return n;
  }

  /** Online: line the local list up with the server (revoked elsewhere → delete here; expiry/first-play from the server). */
  async sync(): Promise<void> {
    let server: DownloadView[];
    try {
      server = await this.d.api.list();
    } catch {
      return;
    }
    const byId = new Map(server.map((s) => [s.id, s]));
    for (const l of await this.d.meta.all()) {
      let s = byId.get(l.rec.id);
      // a copy that finished here while the server never heard (complete() failed, then the server's sweep gave it up as
      // 'failed'): tell it again instead of deleting a good copy
      if (s && (s.state === 'failed' || s.state === 'issued') && l.status === 'done') {
        const v = await this.d.api.complete(l.rec.id, l.bytesDone).catch(() => null);
        if (v) s = v;
      }
      // a part-saved copy the server gave up on (no word for hours) stays: Resume asks the server to carry it on
      const partial = l.status === 'paused' || l.status === 'downloading' || l.status === 'queued';
      if (!s || s.state === 'revoked' || (s.state === 'failed' && !partial)) {
        this.d.native?.remove(l.rec.id);
        await this.d.files.removeAll(l.rec.id);
        await this.d.meta.remove(l.rec.id);
      } else {
        let v = s;
        // played offline: the server has not heard of the first play yet. Tell it now; until it answers the local (shorter) clock
        // stands. Taking the server's expiry as it was gave an offline-played copy its full pre-play lifetime back.
        // (the server starts its clock when it hears, possibly days later: the earlier local end stands)
        if (l.rec.firstPlayedAt && !s.firstPlayedAt) v = await this.d.api.played(l.rec.id).then((x) => ({ ...x, expiresAt: Math.min(x.expiresAt, l.rec.expiresAt) }), () => ({ ...s, expiresAt: Math.min(s.expiresAt, l.rec.expiresAt) }));
        // an unwatched copy renews while online (a fresh window, never past the hard cap): like "renew download" on the streaming apps
        if (l.status === 'done' && wantsRenew({ ...l.rec, ...v, keepDays: v.keepDays ?? l.rec.keepDays }, this.now())) v = await this.d.api.renew(l.rec.id).catch(() => v);
        l.rec = { ...l.rec, expiresAt: v.expiresAt, firstPlayedAt: v.firstPlayedAt ?? l.rec.firstPlayedAt, revokedAt: v.revokedAt, keepDays: v.keepDays ?? l.rec.keepDays, afterPlayHours: v.afterPlayHours ?? l.rec.afterPlayHours };
        await this.d.meta.put(l);
        if (this.d.native && l.entry === 'native') this.d.native.update(this.nativeCopy(l));
      }
    }
    await this.sweep();
    this.emit();
  }
}

export type { DownloadRecord };

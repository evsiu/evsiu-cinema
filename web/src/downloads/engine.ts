// The download engine: asks the server for a licence + a capped HLS session, crawls the playlists, stores every file
// locally (Cache API via FileStore), saves subtitles as local VTT, then tells the server it is complete. Resumable:
// a re-run skips files that are already stored. Local expiry is enforced here too (the service worker refuses
// expired copies; sweep() deletes them), so it works with no network.
import { isExpired, type DownloadQuality, type DownloadRecord, type DownloadView } from '../../../shared/downloads';
import type { PlaybackSession } from '../../../shared/types';
import { contentTypeFor, firstVariantOnly, nameAllocator, rewritePlaylist, type Ref } from './hlsrewrite';
import type { FileStore, LocalDownload, MetaStore } from './store';

export interface DownloadApi {
  create(body: { titleId: string; episodeId?: string; quality: DownloadQuality; deviceId: string; deviceName: string; poster?: string; kind?: 'movie' | 'show' }): Promise<{ download: DownloadView; session: PlaybackSession; estimateBytes: number }>;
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
  async start(o: { titleId: string; episodeId?: string; quality: DownloadQuality; deviceId: string; deviceName: string; poster?: string; kind?: 'movie' | 'show' }): Promise<LocalDownload> {
    const { download, session } = await this.d.api.create(o);
    const local: LocalDownload = { rec: download, status: 'queued', progress: 0, bytesDone: 0, subs: [], audio: session.audioTracks.map((a) => ({ label: a.label, language: a.language })), durationSec: session.durationSec, chapters: session.chapters ?? [], positionSec: 0 };
    await this.d.meta.put(local);
    this.emit();
    await this.run(local, session);
    return (await this.d.meta.get(download.id)) ?? local;
  }

  /** Resume a download that stopped part-way (the licence is still valid); needs a fresh session from the server. */
  async resume(id: string, fresh: () => Promise<PlaybackSession>): Promise<void> {
    const l = await this.d.meta.get(id);
    if (!l || l.status === 'done') return;
    await this.run(l, await fresh());
  }

  pause(id: string): void {
    this.running.get(id)?.abort();
  }

  private async run(l: LocalDownload, session: PlaybackSession): Promise<void> {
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
      await set({ subs, progress: 1, status: 'done' });
      await this.d.api.complete(id, l.bytesDone).then((v) => set({ rec: { ...l.rec, ...v } })).catch(() => undefined);
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError';
      await set({ status: aborted ? 'paused' : 'error', error: aborted ? undefined : (e as Error).message || 'Download failed' });
      if (!aborted) await this.d.api.failed(id).catch(() => undefined);
    } finally {
      this.running.delete(id);
    }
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
        const afterPlay = 48 * 3_600_000;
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
    await this.d.files.removeAll(id);
    await this.d.meta.remove(id);
    await this.d.api.revoke(id).catch(() => undefined);
    this.emit();
  }

  /** A download that was running when the page closed cannot continue by itself: say so instead of showing progress forever. */
  async recoverInterrupted(): Promise<void> {
    for (const l of await this.d.meta.all()) {
      if ((l.status === 'downloading' || l.status === 'queued') && !this.running.has(l.rec.id)) {
        l.status = 'error';
        l.error = 'Interrupted — delete it and download again';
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
      if (!s || s.state === 'revoked' || s.state === 'failed') {
        await this.d.files.removeAll(l.rec.id);
        await this.d.meta.remove(l.rec.id);
      } else {
        let v = s;
        // played offline: the server has not heard of the first play yet. Tell it now; until it answers the local (shorter) clock
        // stands. Taking the server's expiry as it was gave an offline-played copy its full pre-play lifetime back.
        // (the server starts its clock when it hears, possibly days later: the earlier local end stands)
        if (l.rec.firstPlayedAt && !s.firstPlayedAt) v = await this.d.api.played(l.rec.id).then((x) => ({ ...x, expiresAt: Math.min(x.expiresAt, l.rec.expiresAt) }), () => ({ ...s, expiresAt: Math.min(s.expiresAt, l.rec.expiresAt) }));
        l.rec = { ...l.rec, expiresAt: v.expiresAt, firstPlayedAt: v.firstPlayedAt ?? l.rec.firstPlayedAt, revokedAt: v.revokedAt };
        await this.d.meta.put(l);
      }
    }
    await this.sweep();
    this.emit();
  }
}

export type { DownloadRecord };

// The download engine: asks the server for a licence + a capped HLS session, crawls the playlists, stores every file
// locally (Cache API via FileStore), saves subtitles as local VTT, then tells the server it is complete. Resumable:
// a re-run skips files that are already stored. Local expiry is enforced here too (the service worker refuses
// expired copies; sweep() deletes them), so it works with no network.
import { estimateBytes, isExpired, policyFor, wantsRenew, type DownloadQuality, type DownloadRecord, type DownloadView } from '../../../shared/downloads';
import { inYourOrder } from '../../../shared/track-order';
import type { PlaybackSession } from '../../../shared/types';
import { contentTypeFor, firstVariantOnly, firstVariantUrl, nameAllocator, rewritePlaylist, type Ref } from './hlsrewrite';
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

/** what a server / network failure means for a download: `retry` = the same request may work in a moment (no connection, a restart,
 *  a busy server), `stream` = the stream itself is gone (a server restart, a long pause): only a fresh one helps, `fatal` = asking again won't help */
export function failureKind(e: unknown): 'retry' | 'stream' | 'fatal' {
  const x = e as { name?: string; status?: number } | null;
  if (!x || x.name === 'AbortError' || isQuotaError(e)) return 'fatal';
  if (x.name === 'TypeError' || x.name === 'TimeoutError' || x.name === 'NetworkError') return 'retry';
  const st = x.status;
  if (st === undefined) return 'fatal';
  if (st === 0 || st === 408 || st === 425 || st === 429 || st >= 500) return 'retry';
  return st === 401 || st === 403 || st === 404 || st === 410 ? 'stream' : 'fatal';
}

const aborted = (): Error => Object.assign(new Error('stopped'), { name: 'AbortError' });
const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((res, rej) => {
  if (signal?.aborted) return rej(aborted());
  const stop = () => (clearTimeout(t), rej(aborted()));
  const t = setTimeout(() => (signal?.removeEventListener('abort', stop), res()), ms);
  signal?.addEventListener('abort', stop, { once: true });
});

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
  create(body: StartOpts): Promise<{ download: DownloadView; session: PlaybackSession; estimateBytes: number; audioLang?: string }>;
  /** a fresh stream for a copy that stopped part-way */
  session(id: string, o?: { audioLang?: string }): Promise<PlaybackSession>;
  complete(id: string, bytes: number): Promise<DownloadView>;
  failed(id: string): Promise<void>;
  played(id: string): Promise<DownloadView>;
  renew(id: string): Promise<DownloadView>;
  revoke(id: string): Promise<void>;
  list(): Promise<DownloadView[]>;
  /** paused: the server may stop making the stream */
  stop?(id: string): Promise<void>;
  /** where the copy was watched to, for Continue Watching on every device */
  position?(id: string, p: { positionSec: number; durationSec?: number; at: number; creditsAtSec?: number }): Promise<DownloadView>;
  /** who is signed in: another profile's copies on this device are not in this one's list, and must not be taken for deleted ones */
  profileId?(): string | undefined;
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
  /** the TV app saves the bytes itself (native/downloads.ts): no playlist crawl here, only its progress */
  native?: import('../native/downloads').NativeDl | null;
  /** how often the native progress is read (ms; default 1000) */
  pollMs?: number;
  /** how many looks a just-started native copy may still answer as before (default 15, about 9 s) */
  settlePolls?: number;
  /** this device's id at the server (one licence per title per device) */
  deviceId?: string;
  /** waits before a failed piece is asked again (ms) */
  retryMs?: number[];
  /** waits before the download carries on with a fresh stream after a piece kept failing; a saved piece in between starts the list again (ms) */
  restartMs?: number[];
  /** run `f` as the only tab working on `id`; false when another tab is on it (Web Locks; absent: this is the only tab) */
  lock?(id: string, f: () => Promise<void>): Promise<boolean>;
}

type Listener = () => void;

/** what a stream is made of: the file, the codecs and every piece's length */
function shapeOf(session: PlaybackSession, texts: ReadonlyMap<string, string>): string {
  let h = 5381;
  let pieces = 0;
  let codecs = '';
  for (const t of texts.values()) {
    for (const line of t.split(/\r?\n/)) {
      if (line.startsWith('#EXT-X-STREAM-INF')) codecs = `${/CODECS="([^"]*)"/.exec(line)?.[1] ?? ''}/${/RESOLUTION=([\dx]+)/.exec(line)?.[1] ?? ''}`;
      if (!line.startsWith('#EXTINF')) continue;
      pieces++;
      for (let i = 0; i < line.length; i++) h = ((h * 33) ^ line.charCodeAt(i)) >>> 0;
    }
  }
  return `${session.mediaSourceId ?? ''}|${codecs}|${pieces}|${h.toString(36)}`;
}

export class DownloadEngine {
  private listeners = new Set<Listener>();
  private running = new Map<string, { ac: AbortController; done: Promise<void> }>();
  /** copies being deleted: what still runs for one never writes its row again */
  private gone = new Set<string>();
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

  /** the licence and stream for a new copy. A licence this device holds at the server without a copy here (deleted with no connection,
   *  or the browser cleared its storage) used to refuse the download as "already downloaded" for up to two weeks: it is given back first */
  private async create(o: StartOpts): ReturnType<DownloadApi['create']> {
    try {
      return await this.d.api.create(o);
    } catch (e) {
      if ((e as { code?: string }).code !== 'download_exists') throw e;
      const here = new Set((await this.d.meta.all()).map((l) => l.rec.id));
      const stale = (await this.d.api.list()).filter((v) => v.deviceId === o.deviceId && v.titleId === o.titleId && (v.episodeId ?? '') === (o.episodeId ?? '') && (v.state === 'issued' || v.state === 'ready'));
      if (!stale.length || stale.some((v) => here.has(v.id))) throw e;
      for (const v of stale) await this.d.api.revoke(v.id);
      return this.d.api.create(o);
    }
  }

  /** Start a new download (movie, or one episode). Resolves when it is stored (or throws). `signal`: cancelled before it had a row here. */
  async start(o: StartOpts, signal?: AbortSignal): Promise<LocalDownload> {
    const { download, session, audioLang } = await this.create(o);
    if (signal?.aborted) {
      await this.d.api.revoke(download.id).catch(() => undefined);
      throw aborted();
    }
    const id = download.id;
    const cancel = () => this.running.get(id)?.ac.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const local: LocalDownload = { rec: { keepDays: o.keepDays, afterPlayHours: o.afterPlayHours, ...download }, status: 'queued', progress: 0, bytesDone: 0, subs: [], audio: session.audioTracks.map((a) => ({ label: a.label, language: a.language })), durationSec: session.durationSec, chapters: session.chapters ?? [], positionSec: download.resume?.positionSec ?? 0, positionAt: download.resume?.at, audioLang };
    await this.d.meta.put(local);
    this.emit();
    await this.run(local, session);
    signal?.removeEventListener('abort', cancel);
    if (signal?.aborted) {
      await this.remove(id);
      throw aborted();
    }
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
    // an older TV app carries on from what its cache holds only with the stream it was given (a new one starts again from nothing): that one
    // first, a fresh one when it is gone
    if (this.d.native && !this.d.native.keeps && l.nativeUrl) {
      await this.run({ ...l, status: 'queued', error: undefined, reason: undefined }, null);
      const out = await this.d.meta.get(id);
      if (out?.status === 'paused' && out.reason === 'space') throw new OutOfSpaceError();
      return out;
    }
    let session: PlaybackSession;
    try {
      session = await this.d.api.session(id, { audioLang: l.audioLang });
    } catch (e) {
      // no connection carries on by itself later; a refusal (the copy ended, the title is gone) does not
      const wait = failureKind(e) === 'retry';
      // removed while the server was asked: nothing may bring its row back
      if (await this.d.meta.get(id)) await this.d.meta.put({ ...l, status: wait ? 'paused' : 'error', error: (e as Error).message || 'Couldn’t reach the server', reason: wait ? 'offline' : undefined });
      this.emit();
      throw e;
    }
    const now = await this.d.meta.get(id);
    if (!now) {
      await this.d.api.revoke(id).catch(() => undefined);
      return undefined;
    }
    await this.run({ ...now, status: 'queued', error: undefined, reason: undefined }, session);
    const out = await this.d.meta.get(id);
    if (out?.status === 'paused' && out.reason === 'space') throw new OutOfSpaceError();
    return out;
  }

  pause(id: string): void {
    this.running.get(id)?.ac.abort();
  }

  /** end a running download and wait until it has really stopped, so nothing it was still writing lands after a delete */
  private async halt(id: string): Promise<void> {
    const r = this.running.get(id);
    r?.ac.abort();
    await r?.done;
  }

  private run(l: LocalDownload, session: PlaybackSession | null): Promise<void> {
    const id = l.rec.id;
    const ac = new AbortController();
    const work = () => this.work(l, session, ac);
    const done = (this.d.lock ? this.d.lock(id, work).then(() => undefined) : work()).catch(() => undefined).then(() => {
      this.running.delete(id);
      this.emit();
    });
    this.running.set(id, { ac, done });
    return done;
  }

  /** ask for one piece, again after a short wait when the connection or the server hiccups */
  private async again<T>(f: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const waits = this.d.retryMs ?? [1000, 3000, 8000];
    for (let i = 0; ; i++) {
      try {
        return await f();
      } catch (e) {
        if (signal.aborted) throw aborted();
        if (failureKind(e) !== 'retry' || i >= waits.length) throw e;
        await sleep(waits[i]!, signal);
      }
    }
  }

  /** the whole copy; when its stream dies on the way (a server restart, a long sleep) it carries on with a fresh one. No `first`: the TV app
   *  is (or was) saving it already, from the stream it has */
  private async passes(l: LocalDownload, first: PlaybackSession | null, signal: AbortSignal, set: (p: Partial<LocalDownload>) => Promise<void>): Promise<PlaybackSession | null> {
    const waits = this.d.restartMs ?? [2000, 10_000, 30_000, 60_000];
    let session: PlaybackSession | null = first;
    let left = 0;
    let follow = !first && !!this.d.native && !!l.nativeUrl;
    for (;;) {
      const had = l.bytesDone;
      const followed = follow;
      try {
        if (!follow) session ??= await this.d.api.session(l.rec.id, { audioLang: l.audioLang });
        if (this.d.native) await this.nativePass(l, session, signal, set);
        else await this.pass(l, session!, signal, set);
        return session;
      } catch (e) {
        if (signal.aborted) throw aborted();
        // a refusal from the licence itself (ended, removed) is final; from the stream it only means "ask for a new one"
        const kind = session || followed || failureKind(e) === 'retry' ? failureKind(e) : 'fatal';
        follow = false;
        if (l.bytesDone > had) left = 0;
        if (kind === 'fatal' || left >= waits.length || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw e;
        await sleep(waits[left++]!, signal);
        session = null;
      }
    }
  }

  private async pass(l: LocalDownload, session: PlaybackSession, signal: AbortSignal, set: (p: Partial<LocalDownload>) => Promise<void>): Promise<void> {
    const id = l.rec.id;
    const text$ = (u: string) => this.again(() => this.d.fetchText(u, signal), signal);
    const buf$ = (u: string) => this.again(() => this.d.fetchBuf(u, signal), signal);
    const n = nameAllocator();
    const texts = new Map<string, string>();
    // 1. direct files (no HLS): one big file
    if (session.protocol === 'direct') {
      const ref: Ref = { url: new URL(session.url, location.href).toString(), name: 'video.mp4', playlist: false };
      const buf = await buf$(ref.url);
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
        let text = await text$(q.url);
        if (first) text = firstVariantOnly(text);
        first = false;
        const before = n.refs.length;
        const rewritten = rewritePlaylist(text, q.url, n.alloc);
        texts.set(q.out, rewritten);
        for (const r of n.refs.slice(before)) (r.playlist ? queue.push({ url: r.url, out: r.name }) : bin.push(r));
      }
      // the pieces already here came from another version of the title (a better copy arrived, the browser now takes another codec): start over,
      // half of one and half of the other would break in the middle
      const shape = shapeOf(session, texts);
      if (l.shape && l.shape !== shape) {
        await this.d.files.removeAll(id);
        await set({ bytesDone: 0, progress: 0 });
      }
      await set({ shape });
      for (const [name, body] of texts) await this.d.files.put(id, name, body, contentTypeFor(name));
      // 3. segments, N at a time, skipping files already stored (resume)
      const total = bin.length || 1;
      let done = 0;
      // a resumed download keeps counting from what it had stored (the files it skips below were counted then): the size it reports
      // as complete used to be only the part fetched after the resume
      let bytes = l.bytesDone || 0;
      const conc = this.d.concurrency ?? 4;
      let i = 0;
      const here = await this.d.files.names(id);
      // one failed segment stops the other workers too (they used to keep fetching until the list ran out)
      let failure: unknown = null;
      const worker = async () => {
        while (i < bin.length && failure === null) {
          const r = bin[i++];
          if (!here.has(r.name)) {
            const buf = await buf$(r.url);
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
      const saved = await this.d.files.names(id);
      if (bin.some((r) => !saved.has(r.name))) throw new Error('A part of this download is missing — tap to retry');
      await set({ entry: entryName, bytesDone: bytes });
    }
  }

  private async work(l: LocalDownload, session: PlaybackSession | null, ac: AbortController): Promise<void> {
    const id = l.rec.id;
    const set = async (p: Partial<LocalDownload>) => {
      Object.assign(l, p);
      if (this.gone.has(id)) return;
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
      const used = (await this.passes(l, session, ac.signal, set))!;
      // 4. subtitles → local VTT (best effort; a missing one never fails the download)
      const tracks = inYourOrder(used.subtitleTracks ?? [], undefined, true).filter((t) => !t.dup && t.url && (!t.format || t.format === 'vtt'));
      const got: (LocalDownload['subs'][number] | undefined)[] = [];
      let k = 0;
      const subWorker = async () => {
        while (k < tracks.length) {
          const at = k++;
          const t = tracks[at]!;
          const name = `sub${at}.vtt`;
          try {
            await this.d.files.put(id, name, await this.d.fetchText(new URL(t.url!, location.href).toString(), ac.signal), 'text/vtt');
            got[at] = { label: t.label, language: t.language, name };
          } catch {
            /* skip */
          }
        }
      };
      // a film can have 30 languages: one after another they were a wait at 95 %
      await Promise.all(Array.from({ length: 4 }, subWorker));
      const subs = got.filter((x): x is LocalDownload['subs'][number] => !!x);
      if (ac.signal.aborted) throw aborted();
      await set({ subs, progress: 1, status: 'done', error: undefined, reason: undefined });
      await this.d.api.complete(id, l.bytesDone).then((v) => set({ rec: { ...l.rec, ...v } })).catch(() => undefined);
    } catch (e) {
      // paused, out of space or offline: the copy keeps every whole file it stored (a file is written in one go, never half) and
      // carries on from there; only a real fault (the server refused, a broken stream) is an error
      const stopped = (e as Error).name === 'AbortError' || ac.signal.aborted;
      const space = !stopped && isQuotaError(e);
      const offline = !stopped && !space && (failureKind(e) === 'retry' || (typeof navigator !== 'undefined' && navigator.onLine === false));
      if (!this.d.native || this.d.native.keeps) void this.d.api.stop?.(id).catch(() => undefined);
      if (stopped || space || offline) await set({ status: 'paused', error: space ? 'Not enough space on this device' : offline ? 'Waiting for a connection' : undefined, reason: space ? 'space' : offline ? 'offline' : 'user' });
      else {
        await set({ status: 'error', error: (e as Error).message || 'Download failed', reason: undefined });
        await this.d.api.failed(id).catch(() => undefined);
      }
    }
  }

  /** how the TV app's copy is doing right now */
  private async nativeState(id: string): Promise<ReturnType<import('../native/downloads').NativeDl['state']>> {
    const nat = this.d.native!;
    return nat.read ? nat.read(id) : nat.state(id);
  }

  /** the TV app's copy: it saves the bytes itself, this follows it until the copy is whole */
  private async runNative(l: LocalDownload, session: PlaybackSession | null, signal: AbortSignal, set: (p: Partial<LocalDownload>) => Promise<void>): Promise<void> {
    const nat = this.d.native!;
    const id = l.rec.id;
    await this.passes(l, session, signal, set);
    await set({ entry: 'native', bytesDone: (await this.nativeState(id)).bytes || l.bytesDone, subs: [], progress: 1, status: 'done', error: undefined, reason: undefined });
    await this.d.api.complete(id, l.bytesDone).then((v) => set({ rec: { ...l.rec, ...v } })).catch(() => undefined);
    nat.update(this.nativeCopy(l));
  }

  /** hand the TV app one stream (none: it carries on with the one it has) and follow it to the end */
  private async nativePass(l: LocalDownload, session: PlaybackSession | null, signal: AbortSignal, set: (p: Partial<LocalDownload>) => Promise<void>): Promise<void> {
    const nat = this.d.native!;
    const id = l.rec.id;
    const noRoom = () => Object.assign(new Error('Not enough space on this device'), { name: 'QuotaExceededError' });
    const size = (s: PlaybackSession | null) => (l.rec.quality === 'original' && s?.fileBytes) || estimateBytes(l.durationSec, l.rec.quality);
    let asked = true;
    if (session) {
      const { url, shape } = await this.nativeStream(session, signal);
      const fresh = !!l.shape && l.shape !== shape;
      // an older app files the pieces under the stream they came from: what the last one saved is no use to this one, and would never be deleted
      if (!nat.keeps && l.nativeUrl && l.nativeUrl !== url) nat.remove(id);
      const tracks = inYourOrder((session.subtitleTracks ?? []).filter((t) => !t.dup), undefined, true);
      const subs = tracks.filter((t) => t.url && (!t.format || t.format === 'vtt')).map((t) => ({ index: t.index, label: t.label, language: t.language, url: new URL(t.url!, location.href).toString() }));
      // the file itself carries its own tracks: the app needs the whole list to find each one in it
      const whole = session.protocol === 'direct';
      const extra = whole
        ? {
            audioTracks: session.audioTracks.map((t) => ({ index: t.index, label: t.label, language: t.language, codec: t.codec, isDefault: t.isDefault, dup: t.dup })),
            ...(session.audioChoice ? { audioIndex: session.audioChoice.index } : {}),
            subtitleTracks: (session.subtitleTracks ?? []).map((t) => ({ index: t.index, label: t.label, language: t.language, format: t.format, dup: t.dup })),
          }
        : {};
      const r = nat.start({ ...this.nativeCopy(l), url, subs, ...extra, bytes: size(session), ...(fresh ? { fresh: true } : {}) });
      if (r === 'space') throw noRoom();
      if (r === 'bad') throw new Error('This TV app couldn’t start the download');
      await set({ nativeUrl: url, entry: 'native', shape, ...(fresh ? { bytesDone: 0, progress: 0 } : {}) });
    } else if (['downloading', 'done'].includes((await this.nativeState(id)).state)) asked = false; // ('queued' is also how a paused one reads: starting it again is harmless)
    else if (nat.start({ ...this.nativeCopy(l), bytes: size(null) }) === 'space') throw noRoom();
    let looks = 0;
    // closer at the start (it should show at once that it is running) and near the end, once a second in between
    const wait = (near: boolean) => this.d.pollMs ?? (looks++ < 8 || near ? 300 : 1000);
    // the app takes a moment to note a start: until then it still tells how the last try ended (or that it knows no such copy)
    let settle = asked ? (this.d.settlePolls ?? 15) : 0;
    for (;;) {
      if (signal.aborted) {
        nat.pause(id);
        throw aborted();
      }
      const st = await this.nativeState(id);
      if (st.state === 'done') return;
      const live = st.state === 'queued' || st.state === 'downloading';
      if (live) settle = 0;
      else if (settle-- <= 0) {
        if (st.state === 'space') throw noRoom();
        throw Object.assign(new Error('Download failed'), { status: 410 }); // its stream is gone: a fresh one carries on
      }
      if (live && (Math.abs(st.progress * 0.95 - l.progress) >= 0.01 || st.bytes !== l.bytesDone)) await set({ progress: Math.min(0.95, st.progress * 0.95), bytesDone: st.bytes });
      await sleep(wait(st.progress > 0.98), signal).catch(() => undefined);
    }
  }

  /** the address the app saves from, and what it is made of. A master playlist can list the same film again in lesser versions (Jellyfin adds
   *  them beside an HDR one) and the app would save them all: it gets the first one's own playlist */
  private async nativeStream(session: PlaybackSession, signal: AbortSignal): Promise<{ url: string; shape: string }> {
    const url = new URL(session.url, location.href).toString();
    if (session.protocol === 'direct') return { url, shape: `file|${session.mediaSourceId ?? ''}|${session.fileBytes ?? 0}` };
    const read = (u: string) => this.again(() => this.d.fetchText(u, signal), signal);
    const master = await read(url);
    const only = firstVariantUrl(master, url);
    const texts = new Map([['master', firstVariantOnly(master)]]);
    if (only) texts.set('media', await read(only));
    return { url: only ?? url, shape: shapeOf(session, texts) };
  }

  /** what the TV app keeps about a copy (core/Offline.kt OfflineCopy) */
  private nativeCopy(l: LocalDownload): object {
    const r = l.rec;
    return { id: r.id, titleId: r.titleId, episodeId: r.episodeId, title: r.title, subtitle: r.subtitle, url: l.nativeUrl, durationSec: l.durationSec, expiresAt: r.expiresAt, afterPlayHours: policyFor(r).afterPlayHours, firstPlayedAt: r.firstPlayedAt, positionSec: l.positionSec, positionAt: l.positionAt };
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

  /** `at`: where the person really is. A finished copy starts over here (`restart`), while the server hears it was watched to the end. */
  async savePosition(id: string, at: number, o: { restart?: boolean; creditsAtSec?: number } = {}): Promise<void> {
    const l = await this.d.meta.get(id);
    if (!l) return;
    const t = this.now();
    l.positionSec = o.restart ? 0 : at;
    l.positionAt = t;
    l.unsent = { positionSec: at, at: t, creditsAtSec: o.creditsAtSec };
    await this.d.meta.put(l);
  }

  /** tell the server where a copy was watched to; with no connection it stays noted and goes with the next sync */
  async sendPosition(id: string): Promise<void> {
    const l = await this.d.meta.get(id);
    const p = l?.unsent;
    if (!l || !p || !this.d.api.position || !this.mine(l)) return;
    try {
      await this.d.api.position(id, { ...p, durationSec: l.durationSec || undefined });
    } catch (e) {
      if (failureKind(e) === 'retry') return; // later
    }
    const now = await this.d.meta.get(id);
    if (now?.unsent && now.unsent.at === p.at) await this.d.meta.put({ ...now, unsent: undefined });
  }

  /** the signed-in profile's copy (several people can save to one iPad; the server only lists and serves each one's own) */
  private mine(l: LocalDownload): boolean {
    const p = this.d.api.profileId?.();
    return !p || !l.rec.profile || l.rec.profile === p;
  }

  /** the row goes first, so the list answers at once; its bytes follow (cut short by a closed app: sweepOrphans finds them at the next start) */
  private async wipe(id: string): Promise<void> {
    this.gone.add(id);
    try {
      await this.d.meta.remove(id);
      this.emit();
      await this.halt(id);
      // (a write that was already on its way when the row went)
      await this.d.meta.remove(id);
      this.d.native?.remove(id);
      await this.d.files.removeAll(id);
    } finally {
      this.gone.delete(id);
    }
  }

  async remove(id: string): Promise<void> {
    // no connection: the licence is given back by the next sync (or by downloading it again)
    await Promise.all([this.wipe(id), this.d.api.revoke(id).catch(() => undefined)]);
    this.emit();
  }

  /** A download that was running when the page closed cannot continue by itself: it is paused (its files are kept) and
   *  carries on from where it stopped when it is tapped. */
  async recoverInterrupted(): Promise<void> {
    for (const l of await this.d.meta.all()) {
      if ((l.status === 'downloading' || l.status === 'queued') && !this.running.has(l.rec.id)) {
        // the TV app keeps saving while the page reloads: follow it again instead of calling it paused
        if (this.d.native && l.nativeUrl && ['queued', 'downloading', 'done'].includes((await this.nativeState(l.rec.id)).state)) {
          void this.run(l, null);
          continue;
        }
        const park = async () => {
          const now = await this.d.meta.get(l.rec.id);
          if (now && (now.status === 'downloading' || now.status === 'queued') && !this.running.has(l.rec.id)) await this.d.meta.put({ ...now, status: 'paused', reason: 'interrupted', error: undefined });
        };
        // another tab that is saving it right now holds its lock: it is not interrupted at all
        if (this.d.lock) await this.d.lock(l.rec.id, park);
        else await park();
      }
    }
  }

  private continuing: Promise<void> | null = null;
  /** carry on, one after another, with every copy that stopped for a reason the person did not choose (the app closed, no connection) */
  autoResume(): Promise<void> {
    return (this.continuing ??= (async () => {
      const p = this.d.api.profileId?.();
      if (this.d.api.profileId && !p) return;
      for (const l of await this.d.meta.all()) {
        if (l.status !== 'paused' || (l.reason !== 'interrupted' && l.reason !== 'offline') || !this.mine(l) || this.running.has(l.rec.id)) continue;
        const ok = await this.resume(l.rec.id).then(() => true, (e) => failureKind(e) !== 'retry');
        if (!ok) return; // still no connection: the next try is for later
      }
    })().catch(() => undefined).then(() => void (this.continuing = null)));
  }

  /** Delete every copy that has ended (local clock or server revoke). Safe to call on boot, on resume and hourly. */
  async sweep(): Promise<number> {
    const t = this.now();
    let n = 0;
    for (const l of await this.d.meta.all()) {
      if (isExpired(l.rec, t)) {
        await this.wipe(l.rec.id);
        n++;
      }
    }
    if (n) this.emit();
    return n;
  }

  /** files with no copy that owns them (an older version could leave some behind): only at a start, before anything is being saved */
  async sweepOrphans(): Promise<number> {
    const ids = (await this.d.files.ids?.()) ?? [];
    if (!ids.length) return 0;
    const here = new Set((await this.d.meta.all()).map((l) => l.rec.id));
    const gone = ids.filter((id) => !here.has(id) && !this.running.has(id));
    for (const id of gone) await this.d.files.removeAll(id);
    return gone.length;
  }

  /** what the TV app did with a finished copy while this page was not there (its offline screen plays copies with no server): the first Play and
   *  the spot are taken over, and a copy it deleted (its time was up) goes here too. True when it is gone. */
  private async nativeNews(l: LocalDownload): Promise<boolean> {
    if (!this.d.native?.keeps || l.entry !== 'native' || l.status !== 'done' || this.running.has(l.rec.id)) return false;
    const st = await this.nativeState(l.rec.id);
    if (st.state === 'missing') {
      await this.remove(l.rec.id);
      return true;
    }
    let changed = false;
    if (st.firstPlayedAt && !l.rec.firstPlayedAt) {
      l.rec = { ...l.rec, firstPlayedAt: st.firstPlayedAt, expiresAt: Math.min(l.rec.expiresAt, st.firstPlayedAt + policyFor(l.rec).afterPlayHours * 3_600_000) };
      changed = true;
    }
    if (st.positionAt && st.positionSec !== undefined && st.positionAt > (l.positionAt ?? 0) + 15_000) {
      // (this page hears the player itself while it is there: a few seconds' difference is the same spot)
      // (0 = played to the end: the copy starts over here, the server hears it was watched)
      l.positionSec = st.positionSec;
      l.positionAt = st.positionAt;
      l.unsent = { positionSec: st.positionSec || l.durationSec, at: st.positionAt };
      changed = true;
    }
    if (changed) await this.d.meta.put(l);
    return false;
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
    const local = await this.d.meta.all();
    // licences this device holds without a copy (deleted while offline, storage cleared): given back, so the title can be saved again and
    // the list on other devices is true. One made in the last two minutes may be a download that is just starting in another tab.
    const here = new Set(local.map((l) => l.rec.id));
    for (const s of server) {
      const age = s.expiresAt - s.remainingMs - s.issuedAt;
      if (this.d.deviceId && s.deviceId === this.d.deviceId && !here.has(s.id) && (s.state === 'ready' || s.state === 'issued') && age > 120_000) await this.d.api.revoke(s.id).catch(() => undefined);
    }
    for (const was of local) {
      if (!this.mine(was)) continue;
      if (await this.nativeNews(was)) continue;
      await this.sendPosition(was.rec.id);
      // being written right now, or deleted / changed since the list was read: never put an old row back over it
      const l = await this.d.meta.get(was.rec.id);
      if (!l || (this.running.has(l.rec.id) && byId.get(l.rec.id)?.state !== 'revoked')) continue;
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
        await this.wipe(l.rec.id);
      } else {
        let v = s;
        // played offline: the server has not heard of the first play yet. Tell it now; until it answers the local (shorter) clock
        // stands. Taking the server's expiry as it was gave an offline-played copy its full pre-play lifetime back.
        // (the server starts its clock when it hears, possibly days later: the earlier local end stands)
        if (l.rec.firstPlayedAt && !s.firstPlayedAt) v = await this.d.api.played(l.rec.id).then((x) => ({ ...x, expiresAt: Math.min(x.expiresAt, l.rec.expiresAt) }), () => ({ ...s, expiresAt: Math.min(s.expiresAt, l.rec.expiresAt) }));
        // an unwatched copy renews while online (a fresh window, never past the hard cap): like "renew download" on the streaming apps
        if (l.status === 'done' && wantsRenew({ ...l.rec, ...v, keepDays: v.keepDays ?? l.rec.keepDays }, this.now())) v = await this.d.api.renew(l.rec.id).catch(() => v);
        l.rec = { ...l.rec, expiresAt: v.expiresAt, firstPlayedAt: v.firstPlayedAt ?? l.rec.firstPlayedAt, revokedAt: v.revokedAt, keepDays: v.keepDays ?? l.rec.keepDays, afterPlayHours: v.afterPlayHours ?? l.rec.afterPlayHours };
        // watched further (or again) on another device since: this copy starts from there too
        if (s.resume && !l.unsent && s.resume.at > (l.positionAt ?? 0)) (l.positionSec = s.resume.positionSec), (l.positionAt = s.resume.at);
        if (!(await this.d.meta.get(l.rec.id))) continue;
        await this.d.meta.put(l);
        if (this.d.native && l.entry === 'native') this.d.native.update(this.nativeCopy(l));
      }
    }
    await this.sweep();
    this.emit();
  }
}

export type { DownloadRecord };

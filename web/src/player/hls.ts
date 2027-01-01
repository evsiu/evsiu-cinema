// Attaching a stream to a <video>: a direct file (or HLS on a browser that plays it natively) goes to `src`; HLS
// anywhere else goes through hls.js (its own lazy chunk). Shared by the player and Multiview, so a transcoded /
// remuxed live channel plays in a Multiview tile on Chrome too (it used to get <video src=*.m3u8> and stay black).
import type Hls from 'hls.js';
import type { ErrorData, HlsConfig } from 'hls.js';

import { mediaRoom, tvEngine, type MediaRoom } from './engineFacts';
import { askLadder, climbLadder, type LadderHls } from './ladder';
import { truePieceTimes } from './pieceTimes';

type HlsCtor = typeof Hls;

export interface AttachOptions {
  startSec?: number;
  /** hls.js settings on top of the defaults below */
  config?: Partial<HlsConfig>;
  /** the hls.js instance once created (the player keeps it for recovery) */
  onHls?: (h: Hls, ctor: HlsCtor) => void;
  /** a fatal hls.js error (non-fatal ones hls.js handles itself) */
  onFatal?: (data: ErrorData, ctor: HlsCtor) => void;
  onFragLoaded?: () => void;
  /** the loaders had stopped while the picture waited and were started again (`state`: what each of them was doing, for the log) */
  onIdleRestart?: (t: number, state: string) => void;
  /** hls.js could not be loaded (offline chunk, the single-file demo) */
  onLoadError?: (e: Error) => void;
}

/** Buffers sized for what a browser / TV can hold (~60 s ahead, ≤ 120 MB) */
const HLS_DEFAULTS: Partial<HlsConfig> = { maxBufferLength: 60, maxMaxBufferLength: 60, maxBufferSize: 120 * 1000 * 1000, backBufferLength: 20 };

/** the most a sound track takes that is sent as it is (Dolby Digital Plus with Atmos); the playlist doesn't say what this one takes */
const SOUND_BPS = 768_000;

/**
 * Buffer lengths that fit the browser's media buffer at this bitrate. Chrome holds ~150 MB of video per element; a 4K remux at
 * 30-60 Mbps fills that with ~20-40 s, so the 60 s ahead + 20 s behind defaults overflowed (12 Dec, The Odyssey in Chrome: "The
 * SourceBuffer is full" every few seconds, the same 20-60 MB piece fetched twice, from Usenet, while the next jump waited).
 * Seconds that fit `room` in total: a short stretch behind (the 10 s back button), the rest ahead. A TV holds a third of that, and only
 * 4 MB of sound, which a Dolby track fills in under a minute whatever the picture takes: there the piece on its way counts too.
 */
export function vodBufferFor(bitsPerSec: number, room: MediaRoom = mediaRoom(false), want = { ahead: HLS_DEFAULTS.maxBufferLength ?? 60, back: HLS_DEFAULTS.backBufferLength ?? 20 }): { maxBufferLength: number; backBufferLength: number } {
  const base = { maxBufferLength: want.ahead, backBufferLength: want.back };
  const small = room.audio !== Infinity;
  if (!(bitsPerSec > 0) && !small) return base;
  const total = Math.min(bitsPerSec > 0 ? (room.video * 8) / bitsPerSec : Infinity, (room.audio * 8) / SOUND_BPS) - (small ? PIECE_SEC : 0);
  if (total >= base.maxBufferLength + base.backBufferLength) return base;
  const back = Math.round(Math.min(base.backBufferLength, Math.max(small ? 2 : 4, total * 0.2)));
  return { maxBufferLength: Math.round(Math.max(Math.min(small ? 5 : 12, base.maxBufferLength), Math.min(base.maxBufferLength, total - back))), backBufferLength: back };
}
/** a piece of film being added while the buffer is at its length (Jellyfin cuts 3 s, or up to the next keyframe) */
const PIECE_SEC = 4;

const topBitrate = (levels: { bitrate?: number; averageBitrate?: number }[]): number => Math.max(0, ...levels.map((l) => Math.max(l.bitrate || 0, l.averageBitrate || 0)));

/** the lengths hls.js was given, shortened to what the engine holds at this bitrate */
export function fitBuffer(c: Pick<HlsConfig, 'maxBufferLength' | 'maxMaxBufferLength' | 'backBufferLength' | 'liveBackBufferLength'>, bitsPerSec: number, room: MediaRoom): void {
  const back = c.liveBackBufferLength ?? c.backBufferLength;
  const fit = vodBufferFor(bitsPerSec, room, { ahead: c.maxBufferLength, back: Number.isFinite(back) ? back : 20 });
  c.maxBufferLength = fit.maxBufferLength;
  c.maxMaxBufferLength = Math.min(c.maxMaxBufferLength, fit.maxBufferLength);
  c.backBufferLength = fit.backBufferLength;
  if (c.liveBackBufferLength != null) c.liveBackBufferLength = fit.backBufferLength;
}

/** the slice of hls.js the seek watchdog needs (a fake in the unit test) */
export interface SeekWatchHls {
  on(ev: string, fn: (ev: string, data: { frag?: { type?: string } }) => void): void;
  off(ev: string, fn: (ev: string, data: { frag?: { type?: string } }) => void): void;
  /** hls.js's main (picture) loader: restarting it alone leaves the sound's request in flight */
  streamController?: { startLoad?: (pos: number) => void };
}

/**
 * After a jump the picture's loader must ask for the new spot at once. 12 Dec (The Odyssey, Chrome): after an audio switch it
 * asked for nothing for 20 s, until the stall check restarted every loader (and with them the sound's request in flight). Now a
 * jump that has not asked for a picture piece within `afterMs`, while the element still waits, restarts the picture's loader alone
 * at the playhead. Returns the detach.
 */
export function watchSeekLoads(h: SeekWatchHls, events: { FRAG_LOADING: string }, v: HTMLVideoElement, afterMs = 2500, onKick?: (t: number) => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // when the last main piece was asked for. hls.js hears 'seeking' first (its listener was added at attachMedia) and may ask
  // for the new spot's piece in that same task, before ours runs: a piece asked for just before our 'seeking' counts too
  // (12 Dec live: the watchdog cut a jump's first piece in flight after 2.5 s and asked for it again)
  let mainAt = -Infinity;
  const onFrag = (_e: string, d: { frag?: { type?: string } }) => {
    if (d.frag?.type === 'main') mainAt = performance.now();
  };
  const onSeeking = () => {
    const seekAt = performance.now();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (mainAt >= seekAt - 50 || v.readyState >= 3) return;
      const sc = h.streamController;
      if (typeof sc?.startLoad !== 'function') return;
      onKick?.(v.currentTime);
      sc.startLoad(v.currentTime);
    }, afterMs);
  };
  h.on(events.FRAG_LOADING, onFrag);
  v.addEventListener('seeking', onSeeking);
  return () => {
    clearTimeout(timer);
    h.off(events.FRAG_LOADING, onFrag);
    v.removeEventListener('seeking', onSeeking);
  };
}

/** the slice of hls.js `openAtSpot` needs (a fake in the unit test) */
export interface SpotHls {
  on(ev: string, fn: () => void): void;
  off(ev: string, fn: () => void): void;
}

/**
 * A film opened part-way starts at its spot instead of jumping there. hls.js jumps right after the first piece is in, while the next ones
 * are being added, and Safari's engine loses such a jump about 1 time in 3 (WebKitGTK 2.52, 25 Dec 2026): everything loaded, no picture,
 * and only a new buffer frees it, whose own first jump could be lost again (3, 9 and 21 s of waiting). A spot set before the element
 * knows the film is where it opens (HTML's "default playback start position"), so there is no jump left to lose. The same after
 * hls.js rebuilds its buffer. Returns the detach.
 */
export function openAtSpot(h: SpotHls, events: Record<'MEDIA_ATTACHED', string>, v: HTMLVideoElement, startSec?: number): () => void {
  let spot = startSec ?? 0;
  // followed while the film is open: by the time hls.js says it is letting go of the buffer the element is back at 0
  const follow = () => {
    if (v.readyState > 0) spot = v.currentTime;
  };
  const opened = () => {
    // (a skip made while the film was still opening has set its own spot already)
    if (spot > 0 && v.readyState === 0 && !v.currentTime) v.currentTime = spot;
  };
  h.on(events.MEDIA_ATTACHED, opened);
  for (const e of ['seeking', 'timeupdate']) v.addEventListener(e, follow);
  return () => {
    h.off(events.MEDIA_ATTACHED, opened);
    for (const e of ['seeking', 'timeupdate']) v.removeEventListener(e, follow);
  };
}

/** what the idle-loader guard needs of a piece hls.js asked for */
interface AskedFrag {
  type?: string;
  sn?: number | 'initSegment';
  stats?: { aborted?: boolean; loading?: { end?: number } };
}
interface IdleWatchData {
  frag?: AskedFrag;
  tracks?: Record<string, { buffer?: { updating: boolean } } | undefined>;
}
/** the slice of hls.js the idle-loader guard needs (a fake in the unit test) */
export interface IdleWatchHls {
  on(ev: string, fn: (ev: string, data: IdleWatchData) => void): void;
  off(ev: string, fn: (ev: string, data: IdleWatchData) => void): void;
  startLoad(pos: number): void;
}
export type IdleWatchEvents = Record<'FRAG_LOADING' | 'FRAG_LOADED' | 'FRAG_BUFFERED' | 'BUFFER_APPENDED' | 'BUFFER_CREATED' | 'BUFFER_FLUSHED' | 'ERROR', string>;

/** nothing asked for, nothing arriving, nothing going into the buffer for this long while the picture waits = the loaders are stuck */
const IDLE_MS = 1200;

/**
 * A picture that waits while nobody loads anything. 24 Dec, live (Night at the Museum, Chrome): after a jump back every piece asked for
 * had come within a second, the player asked for no more sound, and the picture stood still for 20 s until the stall check restarted the
 * loaders. This does the same restart after IDLE_MS. It never cuts a piece on its way (however slow the line), one waiting for its retry
 * or one going into the buffer, and tries twice per wait; then the stall check has it. Returns the detach.
 */
export function watchIdleLoads(h: IdleWatchHls, events: IdleWatchEvents, v: HTMLVideoElement, onKick?: (t: number) => void): () => void {
  const asked = new Map<string, AskedFrag>();
  const buffers = new Set<{ updating: boolean }>();
  let lastAt = performance.now();
  let arrived = false;
  let errorAt = -Infinity;
  let tries = 0;
  const live = () => (lastAt = performance.now());
  const onAsked = (_e: string, d: IdleWatchData) => {
    live();
    if (d.frag?.type) asked.set(d.frag.type, d.frag);
  };
  const onLoaded = (_e: string, d: IdleWatchData) => {
    live();
    arrived = true;
    if (d.frag?.type) asked.delete(d.frag.type);
  };
  const onBuffers = (_e: string, d: IdleWatchData) => {
    live();
    buffers.clear();
    for (const t of Object.values(d.tracks ?? {})) if (t?.buffer) buffers.add(t.buffer);
  };
  const onError = () => {
    live();
    errorAt = lastAt;
  };
  const onSeeking = () => {
    live();
    tries = 0;
  };
  const updating = () => {
    try {
      return [...buffers].some((b) => b.updating);
    } catch {
      return false; // a buffer of a closed media source
    }
  };
  /** the subtitles' pieces do not count: they load beside the film */
  const coming = () => ['main', 'audio'].some((k) => {
    const f = asked.get(k);
    return !!f && !f.stats?.aborted && !f.stats?.loading?.end;
  });
  const id = setInterval(() => {
    const now = performance.now();
    if (v.readyState >= 3 || v.ended) {
      tries = 0;
      return;
    }
    // hls.js waits up to 8 s before it asks for a failed piece again: that is its business
    if (!arrived || tries >= 2 || now - lastAt < IDLE_MS || now - errorAt < 10_000 || coming() || updating()) return;
    tries++;
    live();
    onKick?.(v.currentTime);
    h.startLoad(v.currentTime);
  }, 200);
  const on: [string, (e: string, d: IdleWatchData) => void][] = [
    [events.FRAG_LOADING, onAsked],
    [events.FRAG_LOADED, onLoaded],
    [events.FRAG_BUFFERED, live],
    [events.BUFFER_APPENDED, live],
    [events.BUFFER_FLUSHED, live],
    [events.BUFFER_CREATED, onBuffers],
    [events.ERROR, onError],
  ];
  for (const [e, f] of on) h.on(e, f);
  v.addEventListener('seeking', onSeeking);
  return () => {
    clearInterval(id);
    for (const [e, f] of on) h.off(e, f);
    v.removeEventListener('seeking', onSeeking);
  };
}

/** VOD only: a cold Usenet article fetch + an ffmpeg start can take well over hls.js's default 10 s to first byte, which aborted
 *  and retried the first segment / playlist. Same retry counts as the hls.js 1.7 defaults; live keeps its own settings. */
const VOD_LOAD_POLICIES = {
  fragLoadPolicy: {
    default: { maxTimeToFirstByteMs: 30000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 } },
  },
  playlistLoadPolicy: {
    default: { maxTimeToFirstByteMs: 20000, maxLoadTimeMs: 20000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 2, retryDelayMs: 1000, maxRetryDelayMs: 8000 } },
  },
} as unknown as Partial<HlsConfig>;

/** live callers (the player's live branch, live preview tiles) tune the live edge / start rendition; they keep hls.js's own load policies */
function isLiveConfig(c: Partial<HlsConfig> | undefined): boolean {
  return !!c && (c.liveSyncDurationCount !== undefined || c.abrEwmaDefaultEstimate !== undefined);
}

/** Chrome / Edge / Firefox-class engines: since Chrome 142 canPlayType answers "maybe" for HLS, but its built-in HLS
 *  demuxer rejects live TS streams with DEMUXER_ERROR_COULD_NOT_PARSE (endless "Reconnecting…"). hls.js (MSE) is the
 *  reliable path there; Safari (macOS / iOS / iPadOS) keeps its native HLS. */
let forcedHlsJs = false;
/** a native-HLS play failed here (no picture / refused): every later session on this page goes through hls.js */
export function forceHlsJs(): void {
  forcedHlsJs = true;
}
let adsNeedHlsJs = false;
/** covering a live channel's ad breaks needs the playlist tags, which only hls.js exposes: Safari's native player hides them */
export function setAdsNeedHlsJs(on: boolean): void {
  adsNeedHlsJs = on;
}
export function preferHlsJs(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const w0 = window as unknown as { MediaSource?: unknown; ManagedMediaSource?: unknown };
  if (adsNeedHlsJs && (w0.MediaSource !== undefined || w0.ManagedMediaSource !== undefined)) return true;
  if (forcedHlsJs && (w0.MediaSource !== undefined || w0.ManagedMediaSource !== undefined)) return true;
  const ua = navigator.userAgent;
  // iPhone: native HLS refused the Jellyfin TS playlists outright (MEDIA_ERR_SRC_NOT_SUPPORTED before the first segment) while
  // iPad took them; iOS 17.1+ has the Managed Media Source, which hls.js drives like MSE everywhere else
  if (/iPhone|iPod/.test(ua) && typeof (window as unknown as { ManagedMediaSource?: unknown }).ManagedMediaSource !== 'undefined') return true;
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(ua));
  const mse = typeof (window as unknown as { MediaSource?: unknown }).MediaSource !== 'undefined';
  return !apple && mse;
}

export function needsHlsJs(v: HTMLVideoElement, protocol: 'hls' | 'direct'): boolean {
  return protocol === 'hls' && (!v.canPlayType('application/vnd.apple.mpegurl') || preferHlsJs());
}

/** what hls.js's loaders and buffer queues were doing, in one line for the log (its private fields: anything missing is left out) */
function loaderState(h: Hls): string {
  const x = h as unknown as { networkControllers?: { playlistType?: string; state?: string; fragCurrent?: { sn?: unknown } | null }[]; bufferController?: { operationQueue?: unknown } };
  try {
    const loaders = (x.networkControllers ?? []).filter((c) => c.playlistType).map((c) => `${c.playlistType} ${c.state} ${String(c.fragCurrent?.sn ?? '-')}`);
    return [...loaders, String(x.bufferController?.operationQueue ?? '').trim().replace(/\s+/g, ' ')].join('; ').slice(0, 400);
  } catch {
    return '';
  }
}

/** attach `url` to `v`; returns the detach (destroys hls.js) */
export function attachStream(v: HTMLVideoElement, url: string, protocol: 'hls' | 'direct', o: AttachOptions = {}): () => void {
  let destroyed = false;
  let h: Hls | null = null;
  let unwatch: (() => void) | undefined;
  if (!needsHlsJs(v, protocol)) {
    v.src = url;
    return () => void (destroyed = true);
  }
  // the single-file demo never streams HLS; the constant check lets the bundler drop hls.js from it
  (import.meta.env.VITE_DEMO === '1' ? Promise.reject(new Error('no HLS in demo')) : import('hls.js')).then(
    ({ default: Ctor, FetchLoader }) => {
      if (destroyed) return;
      if (!Ctor.isSupported()) {
        v.src = url;
        return;
      }
      const times = isLiveConfig(o.config) ? null : truePieceTimes(Ctor.DefaultConfig.loader as unknown as Parameters<typeof truePieceTimes>[0], typeof fetch === 'function' && typeof ReadableStream === 'function' ? (FetchLoader as unknown as Parameters<typeof truePieceTimes>[1]) : undefined);
      h = new Ctor({ startPosition: o.startSec || -1, ...HLS_DEFAULTS, ...(times ? { ...VOD_LOAD_POLICIES, fLoader: times.loader as unknown as HlsConfig['fLoader'] } : {}), ...o.config });
      const unspot = isLiveConfig(o.config) ? undefined : openAtSpot(h as unknown as SpotHls, Ctor.Events, v, o.startSec);
      const untime = times?.watch(h as unknown as Parameters<typeof times.watch>[0], Ctor.Events, v);
      const unclimb = isLiveConfig(o.config) || o.config?.maxBufferLength !== undefined ? undefined : climbLadder(h as unknown as LadderHls, Ctor.Events, v, (from, to, line) => console.info(`[hls] quality ${from} -> ${to}, line ${line.toFixed(1)} Mbps, at`, v.currentTime.toFixed(1)));
      unwatch = () => {
        unspot?.();
        untime?.();
        unclimb?.();
      };
      o.onHls?.(h, Ctor);
      h.on(Ctor.Events.ERROR, (_ev, data) => {
        if (destroyed || !data.fatal) return;
        o.onFatal?.(data, Ctor);
      });
      if (o.onFragLoaded) h.on(Ctor.Events.FRAG_LOADED, () => o.onFragLoaded?.());
      // VOD: size the buffer to the stream's bitrate (vodBufferFor) unless the caller set its own lengths
      if (!isLiveConfig(o.config) && o.config?.maxBufferLength === undefined) {
        const hh = h;
        const seekLoads = watchSeekLoads(hh as unknown as SeekWatchHls, Ctor.Events, v, 2500, (t) => console.info('[hls] picture loader restarted after a jump at', t.toFixed(1)));
        const idleLoads = watchIdleLoads(hh as unknown as IdleWatchHls, Ctor.Events, v, (t) => {
          console.info('[hls] nothing was loading while the picture waited: loaders restarted at', t.toFixed(1));
          o.onIdleRestart?.(t, loaderState(hh));
        });
        unwatch = () => {
          unspot?.();
          untime?.();
          unclimb?.();
          seekLoads();
          idleLoads();
        };
        hh.on(Ctor.Events.MANIFEST_PARSED, (_e, d) => fitBuffer(hh.config, topBitrate(d.levels), mediaRoom()));
      } else if (tvEngine()) {
        // live, and tiles: their own lengths fit a desktop, not a TV
        const hh = h;
        hh.on(Ctor.Events.MANIFEST_PARSED, (_e, d) => fitBuffer(hh.config, topBitrate(d.levels), mediaRoom()));
      }
      h.loadSource(unclimb ? askLadder(url) : url);
      h.attachMedia(v);
    },
    (e: Error) => !destroyed && o.onLoadError?.(e),
  );
  return () => {
    destroyed = true;
    unwatch?.();
    h?.destroy();
    h = null;
  };
}

// Attaching a stream to a <video>: a direct file (or HLS on a browser that plays it natively) goes to `src`; HLS
// anywhere else goes through hls.js (its own lazy chunk). Shared by the player and Multiview, so a transcoded /
// remuxed live channel plays in a Multiview tile on Chrome too (it used to get <video src=*.m3u8> and stay black).
import type Hls from 'hls.js';
import type { ErrorData, FetchLoader, FragmentLoaderContext, HlsConfig } from 'hls.js';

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
  /** hls.js could not be loaded (offline chunk, the single-file demo) */
  onLoadError?: (e: Error) => void;
}

/** Jellyfin serves one rendition: buffers sized for what a browser / TV can hold (~60 s ahead, ≤ 120 MB) */
const HLS_DEFAULTS: Partial<HlsConfig> = { maxBufferLength: 60, maxMaxBufferLength: 60, maxBufferSize: 120 * 1000 * 1000, backBufferLength: 20 };

/**
 * Buffer lengths that fit the browser's media buffer at this bitrate. Chrome holds ~150 MB of video per element; a 4K remux at
 * 30-60 Mbps fills that with ~20-40 s, so the 60 s ahead + 20 s behind defaults overflowed (12 Dec, The Odyssey in Chrome: "The
 * SourceBuffer is full" every few seconds, the same 20-60 MB piece fetched twice, from Usenet, while the next jump waited).
 * Seconds that fit `budgetBytes` in total: a short stretch behind (the 10 s back button), the rest ahead.
 */
export function vodBufferFor(bitsPerSec: number, budgetBytes = HLS_DEFAULTS.maxBufferSize ?? 120e6): { maxBufferLength: number; backBufferLength: number } {
  const base = { maxBufferLength: HLS_DEFAULTS.maxBufferLength ?? 60, backBufferLength: HLS_DEFAULTS.backBufferLength ?? 20 };
  if (!(bitsPerSec > 0)) return base;
  const total = (budgetBytes * 8) / bitsPerSec;
  if (total >= base.maxBufferLength + base.backBufferLength) return base;
  const back = Math.round(Math.min(base.backBufferLength, Math.max(4, total * 0.2)));
  return { maxBufferLength: Math.round(Math.max(12, Math.min(base.maxBufferLength, total - back))), backBufferLength: back };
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

/** VOD only: a cold Usenet article fetch + an ffmpeg start can take well over hls.js's default 10 s to first byte, which aborted
 *  and retried the first segment / playlist. Same retry counts as the hls.js 1.7 defaults; live keeps its own settings.
 *  `progressive`: a piece is appended as it arrives, so the picture after a jump shows from the piece's first ~1 s fragment
 *  (the BFF sends a new job's first piece fragment by fragment, server/src/playback/firstpiece.ts), not after all 20-75 MB.
 *  Needs hls.js >= 1.7.5: 1.7.3 checked every later ~1 s slice of a piece against the piece's START time and, once a slice was more
 *  than ~0.1 % of the play position past it (4 s at 57 min), re-anchored its clock to that slice: the rest of the piece landed on top
 *  of the first 4 s, the buffer stopped growing (bufferAppendNoProgress) and the sound moved with it (14 Dec, Edge, Odyssey piece 855). */
const VOD_LOAD_POLICIES = {
  progressive: true,
  fragLoadPolicy: {
    default: { maxTimeToFirstByteMs: 30000, maxLoadTimeMs: 120000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 } },
  },
  playlistLoadPolicy: {
    default: { maxTimeToFirstByteMs: 20000, maxLoadTimeMs: 20000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 2, retryDelayMs: 1000, maxRetryDelayMs: 8000 } },
  },
} as unknown as Partial<HlsConfig>;

/** hls.js keeps a piece back until 128 KB of it are in. That is under 50 ms of a 4K picture but MORE than a whole 3.84 s piece of stereo
 *  sound (92 KB), so sound sent in 0.64 s parts (server/src/playback/audiohls.ts SEG_PARTS) still waited for its last one, and so did
 *  the picture beside it. Sound is passed on from 4 KB; everything else as hls.js does it. */
export const SOUND_CHUNK = 4096;
export function chunkFor(type: string | undefined, highWaterMark: number | undefined): number | undefined {
  return type === 'audio' && highWaterMark !== undefined && Number.isFinite(highWaterMark) ? Math.min(SOUND_CHUNK, highWaterMark) : highWaterMark;
}
function soundFirstLoader(Base: typeof FetchLoader): HlsConfig['fLoader'] {
  if (typeof fetch !== 'function' || typeof ReadableStream !== 'function') return undefined;
  return class extends Base {
    load(...[context, config, callbacks]: Parameters<FetchLoader['load']>): void {
      const type = (context as Partial<FragmentLoaderContext>).frag?.type;
      config.highWaterMark = chunkFor(type, config.highWaterMark) ?? 0; // (made for this one load; hls.js reads its timeout back from it)
      super.load(context, config, callbacks);
    }
  } as unknown as HlsConfig['fLoader'];
}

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
    ({ default: Ctor, FetchLoader: Fetcher }) => {
      if (destroyed) return;
      if (!Ctor.isSupported()) {
        v.src = url;
        return;
      }
      h = new Ctor({ startPosition: o.startSec || -1, ...HLS_DEFAULTS, ...(isLiveConfig(o.config) ? {} : { ...VOD_LOAD_POLICIES, fLoader: soundFirstLoader(Fetcher) }), ...o.config });
      o.onHls?.(h, Ctor);
      h.on(Ctor.Events.ERROR, (_ev, data) => {
        if (destroyed || !data.fatal) return;
        o.onFatal?.(data, Ctor);
      });
      if (o.onFragLoaded) h.on(Ctor.Events.FRAG_LOADED, () => o.onFragLoaded?.());
      // VOD: size the buffer to the stream's bitrate (vodBufferFor) unless the caller set its own lengths
      if (!isLiveConfig(o.config) && o.config?.maxBufferLength === undefined) {
        const hh = h;
        unwatch = watchSeekLoads(hh as unknown as SeekWatchHls, Ctor.Events, v, 2500, (t) => console.info('[hls] picture loader restarted after a jump at', t.toFixed(1)));
        hh.on(Ctor.Events.MANIFEST_PARSED, (_e, d) => {
          const bps = Math.max(0, ...d.levels.map((l) => Math.max(l.bitrate || 0, l.averageBitrate || 0)));
          const fit = vodBufferFor(bps);
          hh.config.maxBufferLength = fit.maxBufferLength;
          hh.config.maxMaxBufferLength = fit.maxBufferLength;
          hh.config.backBufferLength = fit.backBufferLength;
        });
      }
      h.loadSource(url);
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

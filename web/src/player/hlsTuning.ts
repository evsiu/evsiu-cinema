// How hls.js is set up here: buffer sizes, waiting times, the check after a jump and the sound's loader. Kept in hls.js's own chunk
// (vite.config.ts manualChunks), so only a play that uses hls.js loads it and the app's first load stays small.
import type { FetchLoader, FragmentLoaderContext, HlsConfig } from 'hls.js';

/** Jellyfin serves one rendition: buffers sized for what a browser / TV can hold (~60 s ahead, ≤ 120 MB) */
export const HLS_DEFAULTS: Partial<HlsConfig> = { maxBufferLength: 60, maxMaxBufferLength: 60, maxBufferSize: 120 * 1000 * 1000, backBufferLength: 20 };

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
export const VOD_LOAD_POLICIES = {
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
export function chunkFor(type: string | undefined, highWaterMark: number | undefined, clockKnown = true): number | undefined {
  if (type !== 'audio' || highWaterMark === undefined || !Number.isFinite(highWaterMark)) return highWaterMark;
  return clockKnown ? Math.min(SOUND_CHUNK, highWaterMark) : Infinity;
}
/** what hls.js tells about the picture's clock (INIT_PTS_FOUND) */
interface ClockHls {
  on(ev: string, fn: (ev: string, data: { id?: string; frag?: { cc?: number } }) => void): void;
}
/** The sound's loader, and `watch`, which must be called right after `new Hls`.
 *  Until the picture's clock is known (the first picture piece of a start) hls.js parks sound in a cache. A part that comes in after the
 *  clock is found but before hls.js's next 100 ms tick overtakes the parked ones: the last part is lost, the piece never counts as
 *  buffered and no further sound is asked for (23 Dec live, Ray Gunn: frozen at a start for 60 s; tests/av-sync/start-race.ts: 14 of 72
 *  starts). So until then a sound piece is handed over whole, as without `progressive`; a jump knows the clock already. */
export function soundFirstLoader(Base: typeof FetchLoader): { fLoader: HlsConfig['fLoader']; watch: (h: ClockHls, initPtsFound: string) => void } {
  const known = new Set<number>();
  const watch = (h: ClockHls, initPtsFound: string) => h.on(initPtsFound, (_e, d) => void (d.id === 'main' && known.add(d.frag?.cc ?? 0)));
  if (typeof fetch !== 'function' || typeof ReadableStream !== 'function') return { fLoader: undefined, watch };
  const fLoader = class extends Base {
    load(...[context, config, callbacks]: Parameters<FetchLoader['load']>): void {
      const frag = (context as Partial<FragmentLoaderContext>).frag;
      config.highWaterMark = chunkFor(frag?.type, config.highWaterMark, known.has(frag?.cc ?? 0)) ?? 0; // (made for this one load; hls.js reads its timeout back from it)
      super.load(context, config, callbacks);
    }
  } as unknown as HlsConfig['fLoader'];
  return { fLoader, watch };
}

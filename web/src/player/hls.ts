// Attaching a stream to a <video>: a direct file (or HLS on a browser that plays it natively) goes to `src`; HLS
// anywhere else goes through hls.js (its own lazy chunk). Shared by the player and Multiview, so a transcoded /
// remuxed live channel plays in a Multiview tile on Chrome too (it used to get <video src=*.m3u8> and stay black).
import type Hls from 'hls.js';
import type { ErrorData, HlsConfig } from 'hls.js';
import type { SeekWatchHls } from './hlsTuning';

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
  (import.meta.env.VITE_DEMO === '1' ? Promise.reject(new Error('no HLS in demo')) : Promise.all([import('hls.js'), import('./hlsTuning')])).then(
    ([{ default: Ctor, FetchLoader }, tuning]) => {
      if (destroyed) return;
      if (!Ctor.isSupported()) {
        v.src = url;
        return;
      }
      const sound = tuning.soundFirstLoader(FetchLoader);
      h = new Ctor({ startPosition: o.startSec || -1, ...tuning.HLS_DEFAULTS, ...(isLiveConfig(o.config) ? {} : { ...tuning.VOD_LOAD_POLICIES, fLoader: sound.fLoader }), ...o.config });
      sound.watch(h as never, Ctor.Events.INIT_PTS_FOUND);
      o.onHls?.(h, Ctor);
      h.on(Ctor.Events.ERROR, (_ev, data) => {
        if (destroyed || !data.fatal) return;
        o.onFatal?.(data, Ctor);
      });
      if (o.onFragLoaded) h.on(Ctor.Events.FRAG_LOADED, () => o.onFragLoaded?.());
      // VOD: size the buffer to the stream's bitrate (hlsTuning.ts vodBufferFor) unless the caller set its own lengths
      if (!isLiveConfig(o.config) && o.config?.maxBufferLength === undefined) {
        const hh = h;
        unwatch = tuning.watchSeekLoads(hh as unknown as SeekWatchHls, Ctor.Events, v, 2500, (t) => console.info('[hls] picture loader restarted after a jump at', t.toFixed(1)));
        hh.on(Ctor.Events.MANIFEST_PARSED, (_e, d) => {
          const bps = Math.max(0, ...d.levels.map((l) => Math.max(l.bitrate || 0, l.averageBitrate || 0)));
          const fit = tuning.vodBufferFor(bps);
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

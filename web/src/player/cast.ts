// Google Cast sender (phones / Chrome → Chromecast, Google TV, Android TV with Cast). Remote Playback can't cast an
// MSE/hls.js stream, so this uses the Cast SDK with Google's Default Media Receiver: the receiver itself loads the
// BFF's stream URL (direct file or HLS; the play token is in the path, no cookie or header needed).
//
// - The SDK (cast_sender.js) is loaded at runtime from gstatic only when the user taps Cast — never at build time,
//   never on page load.
// - Chrome only exposes the Cast API in a secure context (https://cinema.evsiu.com, or localhost), so the button is
//   hidden on http://IP:8095.
// - The session is started fresh for the receiver's capabilities (H.264 + AAC, MP4 or HLS): Jellyfin transcodes or
//   remuxes what the receiver can't decode (MKV, HEVC Main10 on 1080p Chromecasts, DTS, TrueHD).
// - The receiver must reach the stream URL: it uses the page's own origin, so cinema.evsiu.com has to resolve to the
//   NAS on the LAN for the Chromecast too (router/AdGuard DNS rewrite — ACCESS.md). Through the Cloudflare tunnel video
//   is blocked by design.
import { capsFromProbe, type MediaCaps } from '../../../shared/quality/caps';
import type { CinemaSource, PlaybackSession } from '../../../shared/types';

const SDK = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';

/** a conservative profile every Cast receiver plays (1080p Chromecast 3rd gen and up) */
export const CAST_CAPS: MediaCaps = { ...capsFromProbe('generic', { h264: true, aac: true, nativeHls: true, uhd: false }), nativeHls: true };

type CastNs = {
  framework: {
    CastContext: { getInstance(): CastContextT };
    CastContextEventType: { SESSION_STATE_CHANGED: string };
  };
};
type CastContextT = {
  setOptions(o: Record<string, unknown>): void;
  requestSession(): Promise<unknown>;
  getCurrentSession(): { loadMedia(r: unknown): Promise<unknown>; getCastDevice?(): { friendlyName?: string } } | null;
};
type ChromeCastNs = {
  media: {
    DEFAULT_MEDIA_RECEIVER_APP_ID: string;
    MediaInfo: new (url: string, contentType: string) => Record<string, unknown>;
    MovieMediaMetadata: new () => Record<string, unknown>;
    LoadRequest: new (m: unknown) => Record<string, unknown>;
    StreamType: { BUFFERED: string };
  };
  AutoJoinPolicy: { ORIGIN_SCOPED: string };
  Image: new (url: string) => unknown;
};

const g = window as unknown as { chrome?: { cast?: ChromeCastNs }; cast?: CastNs; __onGCastApiAvailable?: (ok: boolean) => void; __evsiuCastSdk?: string };

/** Chrome-family browser in a secure context, not a TV app / native shell (they are the receivers) */
export function castAvailable(): boolean {
  try {
    if (!window.isSecureContext) return false;
    const ua = navigator.userAgent;
    if (/Tizen|Web0S|SMART-TV|AFT|Android TV|CrKey|BRAVIA/i.test(ua)) return false;
    if ((window as unknown as { evsiuNative?: unknown }).evsiuNative) return false;
    return /Chrome|CriOS|Edg\//.test(ua) && !!(window as unknown as { chrome?: unknown }).chrome;
  } catch {
    return false;
  }
}

let loading: Promise<void> | null = null;
/** inject cast_sender.js once; resolves when the Cast framework says it's available */
export function loadCastSdk(src = g.__evsiuCastSdk ?? SDK): Promise<void> {
  if (g.cast?.framework && g.chrome?.cast) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('The Cast library didn’t load (offline, or blocked by an ad blocker)')), 15_000);
    g.__onGCastApiAvailable = (ok: boolean) => {
      clearTimeout(t);
      if (ok) resolve();
      else reject(new Error('No Cast support in this browser'));
    };
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onerror = () => {
      clearTimeout(t);
      reject(new Error('The Cast library didn’t load (offline, or blocked by an ad blocker)'));
    };
    document.head.appendChild(s);
  }).catch((e: Error) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** the receiver needs a MIME type: HLS, or the direct file's container (Jellyfin puts `container=` on the URL) */
export function castContentType(s: Pick<PlaybackSession, 'protocol' | 'url'>): string {
  if (s.protocol === 'hls') return 'application/x-mpegurl';
  const c = (/[?&]container=([a-z0-9]+)/i.exec(s.url)?.[1] ?? /\.([a-z0-9]{2,4})(?:\?|$)/i.exec(s.url)?.[1] ?? '').toLowerCase();
  return c === 'webm' ? 'video/webm' : c === 'mkv' || c === 'matroska' ? 'video/x-matroska' : 'video/mp4';
}

/**
 * Pick a Cast device (the browser's picker), start a receiver-compatible session at `atSec` and load it on the device.
 * Returns the device name.
 */
export async function castSession(source: CinemaSource, current: PlaybackSession, atSec: number, poster?: string): Promise<string> {
  const start = (source as CinemaSource & { startCastPlayback?: CinemaSource['startPlayback'] }).startCastPlayback;
  if (!start) throw new Error('Casting needs the live server (not the demo)');
  await loadCastSdk();
  const cast = g.cast!;
  const chrome = g.chrome!.cast!;
  const ctx = cast.framework.CastContext.getInstance();
  ctx.setOptions({ receiverApplicationId: chrome.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: chrome.AutoJoinPolicy.ORIGIN_SCOPED });
  await ctx.requestSession();
  const cs = ctx.getCurrentSession();
  if (!cs) throw new Error('No Cast device selected');
  const s = await start.call(source, current.titleId, { episodeId: current.itemId !== current.titleId ? current.itemId : undefined, startSec: atSec, lane: current.lane });
  const info = new chrome.media.MediaInfo(new URL(s.url, location.href).href, castContentType(s));
  info.streamType = chrome.media.StreamType.BUFFERED;
  const md = new chrome.media.MovieMediaMetadata();
  md.title = s.title;
  if (s.subtitle) md.subtitle = s.subtitle;
  if (poster) md.images = [new chrome.Image(new URL(poster, location.href).href)];
  info.metadata = md;
  const req = new chrome.media.LoadRequest(info);
  req.currentTime = atSec;
  req.autoplay = true;
  await cs.loadMedia(req);
  return cs.getCastDevice?.()?.friendlyName ?? 'your Cast device';
}

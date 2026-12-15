// hls.js settings for a live channel, in one place (the player passes them to attachStream). Measured in a real browser with
// scripts/live-ttff.mjs; the numbers and the reasons are in docs/live-startup.md section 5.
import type { HlsConfig } from 'hls.js';

/** what hls.js assumes about the line before it has measured it: the LAN. A start on the best rendition (it fits ~19 Mbit/s). */
export const LAN_ESTIMATE_BPS = 20_000_000;

/**
 * What the page knows about the line, in Mbit/s, or undefined when it knows nothing (then: the LAN).
 *  - `sampled`: data/link.ts, a passive measurement of real traffic
 *  - `downlink`: the engine's own estimate (navigator.connection.downlink); Chromium caps it at 10, so 10 means "fast", not "10"
 *  - `capMbps`: the most the NAS lets this session carry (a remote session's profile cap, `liveLinkCapMbps`)
 * The slowest of what is known wins: a start that is too ambitious costs a stall, a start that is too modest costs a few seconds of a softer picture.
 * `downlink` counts only away from home (a session with a cap): on the home network Edge reported 1.5 on a 10 Gbit/s link (12 Dec 2026), which
 * started CNN on its 360p rung before ABR climbed to 1080p.
 */
export function knownLinkMbps(o: { sampled?: number | null; downlink?: number | null; capMbps?: number | null }): number | undefined {
  const xs: number[] = [];
  if (typeof o.sampled === 'number' && o.sampled > 0) xs.push(o.sampled);
  const remote = typeof o.capMbps === 'number' && o.capMbps > 0;
  if (remote && typeof o.downlink === 'number' && o.downlink > 0 && o.downlink < 9.9) xs.push(o.downlink);
  if (remote) xs.push(o.capMbps!);
  return xs.length ? Math.min(...xs) : undefined;
}

/**
 * The bandwidth hls.js starts with. On the LAN (or when the line is not known) the best rendition the LAN can carry; when a thinner line
 * is known the start rendition is chosen for THAT line, so the first segment is not a download the line cannot do in a few seconds and the
 * picture that appears does not outrun the line (with `progressive` a too-big start rung paints at once and then stalls: measured, 4 stalls
 * in 15 s at 4 Mbit/s against 0 with the estimate). 85 % of the known speed, never below 1 Mbit/s: the lowest rendition is the floor.
 */
export function startEstimateBps(linkMbps: number | null | undefined): number {
  if (typeof linkMbps !== 'number' || !Number.isFinite(linkMbps) || linkMbps <= 0) return LAN_ESTIMATE_BPS;
  return Math.min(LAN_ESTIMATE_BPS, Math.max(1_000_000, Math.round(linkMbps * 1e6 * 0.85)));
}

/**
 * - `progressive`: the first picture is painted from the first bytes of the first segment, not after the whole segment (a 10 s segment of a
 *   3.5 Mbit/s channel is 4.4 MB: 4 s on an 8 Mbit/s line). hls.js uses fetch + ReadableStream for it where the engine has them and the
 *   plain XHR loader everywhere else (Tizen 4 / webOS 4 included), so there is nothing to detect here.
 * - the start rendition follows the measured line (`startEstimateBps`); `safeStart` (the channel's best rendition took too long last time)
 *   starts on the lowest and lets ABR climb as before.
 * - the live edge, buffer and retry settings are the ones that kept channels stable (liveSyncDurationCount 5: five segments behind the edge).
 * - no latency cap (`liveMaxLatencyDurationCount: Infinity`): live has a play bar that rewinds (server/src/live/rewind.ts), and with a cap
 *   hls.js snaps a viewer who scrubbed back further than cap x segment length (14 x 6 s = 84 s) straight to live on its next playlist
 *   reload. Measured 15 Dec 2026 on NBA TV in Edge: a jump to 10 min back played for under 10 s, then sat at live again. A playhead that
 *   falls out of the listed window still goes back to live (hls.js does that whatever the cap); Watch live does it on purpose.
 */
/**
 * A server restart (a deploy, a friend's auto-update) under a playing channel: for a few seconds the playlist poll and the next piece find no
 * server (status 0: connection refused) or the proxy in front answers 502/504. hls.js gives up on a status 0 at once (it reads it as a CORS
 * refusal) and the old exponential wait (up to 8 s apart) left the picture frozen long after the server was back. Live keeps polling at most
 * 2 s apart for about a minute instead, so the buffered seconds carry the picture over the gap; a real refusal (4xx) still ends at once.
 * Same timeouts and timeout retries as before (playlist 15 s x 8, piece 25 s x 4).
 */
const retryNoServer = (cfg: { maxNumRetry: number }, n: number, _timeout: boolean, res: { code?: number } | undefined, retry: boolean): boolean =>
  retry || (n < cfg.maxNumRetry && res?.code === 0);
export const LIVE_LOAD_POLICIES = {
  playlistLoadPolicy: {
    default: {
      maxTimeToFirstByteMs: 15_000,
      maxLoadTimeMs: 15_000,
      timeoutRetry: { maxNumRetry: 8, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
      errorRetry: { maxNumRetry: 30, retryDelayMs: 1000, maxRetryDelayMs: 2000, shouldRetry: retryNoServer },
    },
  },
  fragLoadPolicy: {
    default: {
      maxTimeToFirstByteMs: 25_000,
      maxLoadTimeMs: 25_000,
      timeoutRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
      errorRetry: { maxNumRetry: 12, retryDelayMs: 500, maxRetryDelayMs: 2000, shouldRetry: retryNoServer },
    },
  },
} as unknown as Partial<HlsConfig>;

export function liveHlsConfig(o: { safeStart?: boolean; linkMbps?: number | null } = {}): Partial<HlsConfig> {
  return {
    abrEwmaDefaultEstimate: startEstimateBps(o.linkMbps),
    ...(o.safeStart ? { startLevel: 0 } : {}),
    progressive: true,
    capLevelToPlayerSize: false,
    liveSyncDurationCount: 5,
    liveMaxLatencyDurationCount: Infinity,
    maxBufferLength: 40,
    manifestLoadingTimeOut: 15_000,
    fragLoadingTimeOut: 25_000,
    liveBackBufferLength: 20,
    manifestLoadingMaxRetry: 2,
    ...LIVE_LOAD_POLICIES,
    startFragPrefetch: true,
    maxBufferHole: 1.5,
    nudgeMaxRetry: 12,
    nudgeOffset: 0.2,
  };
}

/** the line speed the page knows right now (see knownLinkMbps), read from the browser */
export function currentLinkMbps(sampled: number | null | undefined, capMbps?: number | null): number | undefined {
  let downlink: number | undefined;
  try { downlink = (navigator as unknown as { connection?: { downlink?: number } }).connection?.downlink; } catch { /* no Network Information API */ }
  return knownLinkMbps({ sampled, downlink, capMbps });
}

/** the parts of hls.js `progressiveOffForEncrypted` needs */
export interface ProgressiveHls {
  config: { progressive?: boolean };
  on(ev: string, fn: (ev: string, data: { frag?: { encrypted?: boolean }; details?: { encryptedFragments?: unknown[] } }) => void): void;
}

/**
 * `progressive` hands hls.js each network chunk as it arrives. For an AES-128 segment that means decrypting chunk by chunk, and hls.js 1.7.3
 * gets that wrong: measured 14 Dec 2026 on Pluto TV channels (387 of the lineup, Edge on the home network, where the page is not a secure
 * context and hls.js decrypts in software), "Found 1639 TS packets that do not start with 0x47" on the first piece of every rung, the player
 * hopped rungs and showed no picture; the same channel, same relay, same settings with `progressive: false` played 720p with no error.
 * So the first sign of encryption (a key being fetched, or a playlist that lists encrypted segments) turns progressive off for the rest of
 * the play. Clear streams keep the early first picture.
 */
export function progressiveOffForEncrypted(h: ProgressiveHls, events: { KEY_LOADING: string; LEVEL_LOADED: string; AUDIO_TRACK_LOADED: string }): void {
  const off = () => {
    if (h.config.progressive) h.config.progressive = false;
  };
  h.on(events.KEY_LOADING, off);
  const onPlaylist = (_e: string, d: { details?: { encryptedFragments?: unknown[] } }) => {
    if (d.details?.encryptedFragments?.length) off();
  };
  h.on(events.LEVEL_LOADED, onPlaylist);
  h.on(events.AUDIO_TRACK_LOADED, onPlaylist);
}

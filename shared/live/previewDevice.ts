// Live / VOD tile previews: what this device can play, how many previews may run at once, and which surface gets the slots.
// Pure (unit-tested in tests/unit/preview-device.test.ts); the browser adapter that gathers the inputs is web/src/components/previewBudget.ts.
// The device matrix and the reasoning are in docs/live-previews.md.

export type DeviceClass =
  | 'fire-tv' | 'android-tv' | 'tizen' | 'webos' | 'tv'
  | 'iphone' | 'ipad' | 'android-phone' | 'android-tablet' | 'mac-safari' | 'desktop';

/** the engine that plays a tile: hls.js on MSE, the browser's own HLS player, or none (the tile keeps its still) */
export type PreviewEngine = 'hlsjs' | 'native' | 'none';

export interface PreviewEnv {
  ua: string;
  /** the 10-foot layout is on (layout-tv) */
  tvLayout: boolean;
  /** viewport <= 760 px wide */
  narrow: boolean;
  touch: boolean;
  /** MediaSource exists (Media Source Extensions) */
  mse: boolean;
  /** ManagedMediaSource exists (iOS / iPadOS / macOS Safari 17.1+) */
  managedMse: boolean;
  /** video.canPlayType('application/vnd.apple.mpegurl') is not empty */
  nativeHls: boolean;
  deviceMemory?: number;
  cores?: number;
  saveData?: boolean;
  reducedMotion?: boolean;
  /** Settings -> Autoplay previews is off */
  autoplayOff?: boolean;
  /** a full-screen player or the docked mini player holds a decoder */
  mainPlayer?: 'none' | 'mini' | 'full';
  /** a muted play() was refused on this device this session (iOS Low Power Mode, a strict autoplay policy) */
  autoplayBlocked?: boolean;
}

export type StillReason = 'reduced-motion' | 'autoplay-off' | 'save-data' | 'no-playback-engine' | 'autoplay-blocked' | 'main-player';

export interface PreviewPolicy {
  device: DeviceClass;
  /** stream: tiles may play; still: every tile keeps its still picture (logo / poster) */
  mode: 'stream' | 'still';
  reason?: StillReason;
  engine: PreviewEngine;
  /** previews that may play at once, across every surface on the page */
  max: number;
  /** focus: a D-pad dwell starts the one tile (TV); viewport: tiles in view play, the hovered / touched one first */
  trigger: 'focus' | 'viewport';
}

export function classifyDevice(env: Pick<PreviewEnv, 'ua' | 'tvLayout' | 'narrow' | 'touch'>): DeviceClass {
  const ua = env.ua;
  if (/Tizen|SMART-TV.*Samsung/i.test(ua)) return 'tizen';
  if (/Web0S|webOS/i.test(ua)) return 'webos';
  if (/\bAFT[A-Z0-9]{1,6}\b|evsiuCinemaTV|AmazonWebAppPlatform/i.test(ua)) return 'fire-tv';
  if (/Android ?TV|BRAVIA|SHIELD|CrKey|SMART-TV|HbbTV/i.test(ua)) return 'android-tv';
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && env.touch)) return 'ipad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) || env.narrow ? 'android-phone' : 'android-tablet';
  if (env.tvLayout) return 'tv';
  const safari = /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android|CriOS|FxiOS/.test(ua);
  if (/Macintosh/.test(ua) && safari) return 'mac-safari';
  return 'desktop';
}

export const isTvDevice = (d: DeviceClass): boolean => d === 'fire-tv' || d === 'android-tv' || d === 'tizen' || d === 'webos' || d === 'tv';

/**
 * Which engine plays an HLS tile here. Mirrors web/src/player/hls.ts preferHlsJs / needsHlsJs (the player's rule), so a tile never takes
 * a different path from the full-screen player on the same device:
 *  - Safari (macOS, iPad): its own HLS player; iPhone: hls.js on the Managed Media Source (iOS 17.1+), else native HLS
 *  - Chromium-class engines (Chrome, Android WebView / Fire TV, Tizen, webOS): hls.js on MSE; native only when there is no MSE
 *  - no MSE and no native HLS: nothing can play it
 */
export function previewEngine(env: Pick<PreviewEnv, 'ua' | 'mse' | 'managedMse' | 'nativeHls'>): PreviewEngine {
  const ua = env.ua;
  const iphone = /iPhone|iPod/.test(ua);
  const apple = iphone || /iPad/.test(ua) || (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(ua));
  if (iphone && env.managedMse) return 'hlsjs';
  if (apple) return env.nativeHls ? 'native' : env.mse ? 'hlsjs' : 'none';
  if (env.mse) return 'hlsjs';
  return env.nativeHls ? 'native' : 'none';
}

/** how many tiles a device can decode at once next to everything else it is doing (TVs: one hardware decoder that does one stream well) */
export function baseBudget(device: DeviceClass, env: Pick<PreviewEnv, 'deviceMemory' | 'cores'>): number {
  const weak = (env.deviceMemory !== undefined && env.deviceMemory <= 2) || (env.cores !== undefined && env.cores <= 4);
  switch (device) {
    case 'fire-tv': case 'android-tv': case 'tizen': case 'webos': case 'tv': return 1;
    case 'iphone': return weak ? 1 : 2;
    case 'android-phone': return weak ? 1 : 2;
    case 'ipad': case 'android-tablet': return weak ? 2 : 3;
    default: return weak ? 2 : 4;
  }
}

export function previewPolicy(env: PreviewEnv): PreviewPolicy {
  const device = classifyDevice(env);
  const tv = isTvDevice(device) || env.tvLayout;
  const engine = previewEngine(env);
  // a narrow window (a phone, a split-screen tablet, a resized browser) has the room of a phone
  const phone = device === 'iphone' || device === 'android-phone' || (env.narrow && !tv);
  let max = tv ? 1 : phone ? Math.min(2, baseBudget(device, env)) : baseBudget(device, env);
  const trigger = tv ? 'focus' : 'viewport';
  const still = (reason: StillReason): PreviewPolicy => ({ device, mode: 'still', reason, engine, max: 0, trigger });
  if (env.reducedMotion) return still('reduced-motion');
  if (env.autoplayOff) return still('autoplay-off');
  if (env.saveData) return still('save-data');
  if (engine === 'none') return still('no-playback-engine');
  if (env.autoplayBlocked) return still('autoplay-blocked');
  // never starve the main player: a TV or a phone has no decoder to spare next to a playing video; a bigger screen gives up half
  const main = env.mainPlayer ?? 'none';
  if (main === 'full') return still('main-player');
  if (main === 'mini') {
    if (tv || phone) return still('main-player');
    max = Math.min(max, 2);
  }
  return { device, mode: 'stream', engine, max, trigger };
}

// ---------- the rendition a tile starts on ----------

export interface Rung { bw: number; height?: number; hevc?: boolean }
/** a tile is a few hundred pixels wide: the best H.264 up to this bandwidth, preferring a rung of at most this height */
export const TILE_MAX_BW = 5_000_000;
export const TILE_PREFER_HEIGHT = 540;

/**
 * The index of the rendition a tile plays: among H.264 rungs with bandwidth <= maxBw the best one that is also <= 540p (480p-class: more
 * than a 16:9 tile of 400 css px can show, a fraction of a 720p decode); if every rung is taller (or has no RESOLUTION) the best that fits;
 * else the best of any codec that fits; else the lowest bandwidth. -1: no rungs. The server trims the master playlist to this rung
 * (server/src/live/livestart.ts trimMasterToTile), so a native-HLS player (Safari, Tizen, webOS) that cannot cap levels from script gets one rendition.
 */
export function pickTileRung(rungs: Rung[], maxBw = TILE_MAX_BW, preferHeight = TILE_PREFER_HEIGHT): number {
  if (!rungs.length) return -1;
  const idx = rungs.map((_, i) => i);
  const byBw = (a: number, b: number) => rungs[b]!.bw - rungs[a]!.bw;
  const fits = idx.filter((i) => rungs[i]!.bw <= maxBw);
  const h264 = fits.filter((i) => !rungs[i]!.hevc);
  const small = h264.filter((i) => (rungs[i]!.height ?? 0) > 0 && rungs[i]!.height! <= preferHeight);
  const best = small.sort(byBw)[0] ?? h264.sort(byBw)[0] ?? fits.sort(byBw)[0];
  if (best !== undefined) return best;
  return idx.sort((a, b) => rungs[a]!.bw - rungs[b]!.bw)[0]!;
}

// ---------- one budget for every surface on the page ----------

export interface SlotRequest {
  owner: string;
  /** channel ids this surface would like to play, best first */
  ids: string[];
  /** when the person last pointed at / focused something on this surface (ms); the most recent surface is served first */
  touch: number;
  /** registration order: breaks ties (the surface that mounted first wins) */
  order: number;
}

/**
 * The page-wide decoder budget. Surfaces (Live strip, Watch stage, time rail) each ask for the channels they want; the budget is shared:
 * every surface gets its first channel (the surface touched last first), then the remaining slots go to the surfaces in the same order. A surface
 * without a slot keeps its stills. Returns owner -> granted ids (order kept).
 */
export function arbitrateSlots(requests: SlotRequest[], budget: number): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of requests) out[r.owner] = [];
  let left = Math.max(0, Math.floor(budget));
  const ranked = [...requests].sort((a, b) => b.touch - a.touch || a.order - b.order);
  // pass 1: every surface gets its first channel (most recently touched first), so a busy rail never blanks the stage; pass 2: the rest by rank
  for (const r of ranked) {
    if (left <= 0) break;
    if (r.ids.length) {
      out[r.owner] = [r.ids[0]!];
      left--;
    }
  }
  for (const r of ranked) {
    if (left <= 0) break;
    const more = r.ids.slice(out[r.owner]!.length, out[r.owner]!.length + left);
    out[r.owner] = out[r.owner]!.concat(more);
    left -= more.length;
  }
  return out;
}

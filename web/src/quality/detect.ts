// Capability detection: MediaCapabilities.decodingInfo (codec + HDR transfer/gamut) with canPlayType fallbacks and
// Tizen hints. Produces ProbeResults → capsFromProbe (pure, unit-tested in tests/unit/quality.test.ts).
import { capsFromProbe, classifyClient, isWebOsUa, speakersMatter, webOsCaps, withSpeakers, type MediaCaps, type ProbeResults } from '../../../shared/quality/caps';
import { nativeCaps, nativeReady } from '../native/bridge';
import { tvEngine } from '../player/engineFacts';
import { preferHlsJs } from '../player/hls';
import { hdrDirect, uhdCapable } from './display';
import { fileDirectOff, withoutFiles } from './fileDirect';
import { applyTvSound } from './tvSound';

let detected: MediaCaps | null = null;

type DecodeCfg = { contentType: string; width?: number; height?: number; bitrate?: number; framerate?: number; transferFunction?: string; colorGamut?: string; hdrMetadataType?: string; channels?: string; spatialRendering?: boolean };

type DecodeInfo = { supported: boolean; smooth: boolean; mc: boolean };

async function decodes(cfg: DecodeCfg, kind: 'video' | 'audio'): Promise<boolean> {
  return (await decodeInfo(cfg, kind)).supported;
}

/** MediaCapabilities answer (supported + smooth), or the canPlayType / MSE fallback (mc: false, smooth unknown). */
async function decodeInfo(cfg: DecodeCfg, kind: 'video' | 'audio'): Promise<DecodeInfo> {
  const mc = (navigator as Navigator & { mediaCapabilities?: { decodingInfo(c: unknown): Promise<{ supported: boolean; smooth?: boolean }> } }).mediaCapabilities;
  try {
    if (mc) {
      const r = await mc.decodingInfo(
        kind === 'video'
          ? { type: 'media-source', video: { contentType: cfg.contentType, width: cfg.width ?? 3840, height: cfg.height ?? 2160, bitrate: cfg.bitrate ?? 20_000_000, framerate: cfg.framerate ?? 24, transferFunction: cfg.transferFunction, colorGamut: cfg.colorGamut, hdrMetadataType: cfg.hdrMetadataType } }
          : { type: 'media-source', audio: { contentType: cfg.contentType, channels: cfg.channels ?? '6', spatialRendering: cfg.spatialRendering } },
      );
      // MediaCapabilities answered: its "no" is final (an MSE / canPlayType "yes" is about the container, and made desktop Chrome claim Dolby it cannot decode)
      return { supported: !!r.supported, smooth: !!r.smooth, mc: true };
    }
  } catch {
    /* MediaCapabilities threw: fall through to canPlayType */
  }
  const fb = (ok: boolean): DecodeInfo => ({ supported: ok, smooth: false, mc: false });
  try {
    if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(cfg.contentType)) return fb(!cfg.transferFunction); // MSE can't tell HDR
    return fb(document.createElement('video').canPlayType(cfg.contentType) === 'probably' && !cfg.transferFunction);
  } catch {
    return fb(false);
  }
}

export async function detectCaps(): Promise<MediaCaps> {
  // inside the Android TV / Fire TV shell: the device's measured decode / HDR / passthrough abilities, asked again on
  // every play (the shell caches them and measures again after an HDMI change or a Soundbar audio change)
  await nativeReady();
  const nc = nativeCaps();
  if (nc) return (detected = nc);
  if (detected) return applyTvSound(detected);
  detected = countSpeakers(await probeBrowser());
  // another output (headphones in, HDMI on): counted again for the next play
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (detected) detected = countSpeakers(detected); });
  (window as unknown as { __evsiuCaps: MediaCaps }).__evsiuCaps = detected;
  return applyTvSound(detected);
}

/** how many speakers the browser plays to (shared/quality/caps.ts withSpeakers); asked only where it decides the sound */
function countSpeakers(c: MediaCaps): MediaCaps {
  if (!speakersMatter(c)) return c;
  let n = 0;
  try {
    const ctx = new AudioContext();
    n = ctx.destination.maxChannelCount;
    void ctx.close().catch(() => undefined);
  } catch {
    /* no Web Audio */
  }
  return withSpeakers(c, n, navigator.userAgent);
}

let webEngine: Promise<MediaCaps> | null = null;

/**
 * Inside the TV app, what the web view's own <video> engine plays (the web player takes over when the native player can't):
 * the browser probe, not the native player's abilities (which include MKV, DD+ passthrough, HEVC Main 10). Android's web view
 * gave silence with 5.1 AAC from the NAS, so it gets stereo.
 */
export function webEngineCaps(): Promise<MediaCaps> {
  const base = (webEngine ??= probeBrowser().then((c) => ({ ...c, passthrough: false, losslessBitstream: false, audio: { ...c.audio, maxChannels: Math.min(c.audio.maxChannels, 2) } })));
  // the web view's own engine played silence once: only AAC for it from now on (the native player is not affected)
  return base.then((c) => (memAudioOff || platformAudioOff() ? withoutPlatformAudio(c) : c));
}

async function probeBrowser(): Promise<MediaCaps> {
  let detected: MediaCaps;
  const tizen = !!(window as unknown as { tizen?: unknown }).tizen || /Tizen/i.test(navigator.userAgent);
  const cls = classifyClient(navigator.userAgent, { tizen, webkitPlaybackTarget: 'WebKitPlaybackTargetAvailabilityEvent' in window });
  const hevc = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
  const hevcMain8 = 'video/mp4; codecs="hvc1.1.6.L153.B0"';
  const v = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodes({ contentType, ...extra }, 'video');
  const a = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodes({ contentType, ...extra }, 'audio');
  const i = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodeInfo({ contentType, ...extra }, 'video');
  const ai = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodeInfo({ contentType, ...extra }, 'audio');
  const pqCfg = { transferFunction: 'pq', colorGamut: 'rec2020', hdrMetadataType: 'smpteSt2086' };
  const hlgCfg = { transferFunction: 'hlg', colorGamut: 'rec2020' };
  const av1Main10 = 'video/mp4; codecs="av01.0.12M.10"';
  const vp9p2 = 'video/webm; codecs="vp09.02.51.10"';
  // 4K decode (3840×2160 is decodeInfo's default size): any codec reported smooth makes the client 4K-capable
  const uhdInfo = Promise.all([i(hevc), i(av1Main10), i(vp9p2), i('video/mp4; codecs="avc1.640033"', { width: 3840, height: 2160 })]);
  // HDR: PQ / HLG with any codec that direct-plays here (not only HEVC — an AV1-only GPU still decodes HDR10 AV1)
  const hdrInfo = Promise.all([v(av1Main10, pqCfg), v(vp9p2, pqCfg), v(av1Main10, hlgCfg), v(vp9p2, hlgCfg)]);
  const [h264, hevcOk, hevc10, av1, vp9, hdr10, hlg, dv, aac, opus, flac, ac3Info, eac3Info, eac3AtmosInfo, hevcL183, h264L51, h264L52, hevc8k, ac4, lpcm] = await Promise.all([
    v('video/mp4; codecs="avc1.640028"', { width: 1920, height: 1080 }),
    // HEVC Main (8-bit) and Main 10 are separate capabilities; a Main-only decoder must not get 10-bit direct play
    v(hevcMain8),
    v(hevc),
    v(av1Main10),
    v(vp9p2),
    v(hevc, pqCfg),
    v(hevc, hlgCfg),
    v('video/mp4; codecs="dvh1.08.06"', { transferFunction: 'pq', colorGamut: 'rec2020' }),
    a('audio/mp4; codecs="mp4a.40.2"'),
    a('audio/webm; codecs="opus"'),
    a('audio/mp4; codecs="flac"'),
    ai('audio/mp4; codecs="ac-3"'),
    ai('audio/mp4; codecs="ec-3"'),
    ai('audio/mp4; codecs="ec-3"', { spatialRendering: true }),
    v('video/mp4; codecs="hvc1.2.4.L183.B0"'),
    v('video/mp4; codecs="avc1.640033"', { width: 1920, height: 1080 }),
    v('video/mp4; codecs="avc1.640034"', { width: 1920, height: 1080 }),
    // 8K: HEVC Main10 level 6.1 at 7680×4320 (only 8K panels / GPUs say yes)
    v('video/mp4; codecs="hvc1.2.4.L183.B0"', { width: 7680, height: 4320, bitrate: 80_000_000 }),
    a('audio/mp4; codecs="ac-4"'),
    a('audio/wav; codecs="1"', { channels: '8' }),
  ]);
  const ac3 = ac3Info.supported, eac3 = eac3Info.supported, eac3Atmos = eac3AtmosInfo.supported;
  const dolbyMc = (ac3 && ac3Info.mc) || (eac3 && eac3Info.mc);
  const u = await uhdInfo;
  const [av1Pq, vp9Pq, av1Hlg, vp9Hlg] = await hdrInfo;
  const screenPx = window.screen.width * (window.devicePixelRatio || 1);
  const uhd = uhdCapable({ screenPx, tizen: cls === 'tizen', mediaCapabilities: u.some((x) => x.mc), smooth4k: u.some((x) => x.supported && x.smooth), supported4k: u.some((x) => x.supported) });
  let hdrScreen: boolean | undefined;
  try {
    hdrScreen = window.matchMedia('(dynamic-range: high)').matches;
  } catch {
    hdrScreen = undefined;
  }
  const hdrOk = hdrDirect({ pq: hdr10 || av1Pq || vp9Pq, hlg: hlg || av1Hlg || vp9Hlg, hdrScreen });
  const conn = (navigator as Navigator & { connection?: { type?: string } }).connection;
  // Samsung: webapis.network.getActiveConnectionType() → 0 none, 1 Wi-Fi, 2 cellular, 3 Ethernet
  let tizenNet: number | undefined;
  try {
    tizenNet = (window as unknown as { webapis?: { network?: { getActiveConnectionType(): number } } }).webapis?.network?.getActiveConnectionType();
  } catch {
    tizenNet = undefined;
  }
  // Samsung: webapis.productinfo.is8KPanelSupported() (2019+ models); a UHD panel can't decode 7680×4320 at all
  let panel8k = false;
  try {
    panel8k = !!(window as unknown as { webapis?: { productinfo?: { is8KPanelSupported?(): boolean } } }).webapis?.productinfo?.is8KPanelSupported?.();
  } catch {
    panel8k = false;
  }
  const probe: ProbeResults = {
    h264, hevcMain8: hevcOk, hevc: hevcOk || hevc10, hevcMain10: hevc10, av1, vp9, hdr10: hdrOk.hdr10, hdr10plus: false, hlg: hdrOk.hlg, dv, aac, opus, flac, ac3, eac3, eac3Atmos, dolbyMc, hevcL183, h264L51, h264L52,
    // the player that will actually play HLS: an iPhone can play it natively but goes through hls.js (player/hls.ts preferHlsJs)
    nativeHls: !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl') && !(cls === 'apple' && preferHlsJs()),
    // round 9: 4K follows the decoder (smooth 4K decode), not the screen size — a 1440p monitor downscales locally
    uhd,
    // 8K needs both an 8K-capable decoder and a screen that shows it (else scaling 8K→4K on the client wastes bandwidth)
    uhd8k: cls === 'tizen' ? panel8k : hevc8k && screenPx >= 7000,
    ac4,
    lpcm,
    wifi: tizenNet === 1 || conn?.type === 'wifi' ? true : undefined,
    ethernet: tizenNet === 3 || conn?.type === 'ethernet' ? true : undefined,
  };
  detected = capsFromProbe(cls, probe);
  // LG webOS: the TV decodes / passes Dolby itself and reports a 1920-px screen (shared/quality/caps.ts webOsCaps)
  if (isWebOsUa(navigator.userAgent)) detected = webOsCaps(detected, { supported4k: u.some((x) => x.supported), hevcMain10: hevc10, hevc4k: hevcOk, ac3, eac3 }); // (hevcOk was asked at 3840x2160)
  // iPhone / iPad (iPadOS reports a Mac with a touch screen)
  if (cls === 'apple' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))) detected = { ...detected, handheld: true };
  // iPhone: HEVC (a remux or a transcode) ended in MEDIA_ERR_SRC_NOT_SUPPORTED; the NAS transcodes to H.264 (QSV) instead, 1080p at most
  if (cls === 'apple' && /iPhone|iPod/.test(navigator.userAgent)) detected = { ...detected, phone: true, video: { ...detected.video, hevc: false, hevcMain10: false, maxWidth: Math.min(detected.video.maxWidth, 1920) } };
  return detected;
}

/**
 * Some devices say they decode Dolby (E-AC-3 / AC-3) and then play it as silence: the browser's capability answer is about the
 * platform decoder, not about what the speakers get. When a title plays with no decoded audio (Player's silent-audio watchdog) this
 * is switched on for the device: from then on the NAS sends AAC instead of Dolby/DTS/TrueHD, which every decoder can play.
 */
// v2 (7 Dec 2026): v1 flags were set by a bug (hls.js/light dropped the converted audio rendition, so every device that needed
// converted sound played silence and was wrongly marked); a new key forgets them
// v3 on a TV's own engine (24 Dec 2026): v2 was set there by a counter that never counts (player/engineFacts.ts), so its Dolby came back as AAC
const AUDIO_OFF_KEY = tvEngine() ? 'evsiu.platformAudioOff.v3' : 'evsiu.platformAudioOff.v2';
export function platformAudioOff(): boolean {
  try {
    return localStorage.getItem(AUDIO_OFF_KEY) === '1';
  } catch {
    return false;
  }
}
export function disablePlatformAudio(): void {
  try {
    localStorage.setItem(AUDIO_OFF_KEY, '1');
  } catch {
    /* private mode: the flag only lasts this page */
  }
  memAudioOff = true;
}
let memAudioOff = false;
const withoutPlatformAudio = (c: MediaCaps): MediaCaps => ({ ...c, audio: { ...c.audio, ac3: false, eac3: false, eac3Atmos: false, ac4: false, dts: false, truehd: false, dtsHd: false, lpcm: false } });

export function currentCaps(): MediaCaps {
  // the Android TV shell answers from its own cache, which it renews after an HDMI change or a Soundbar audio change.
  // The silent-audio flag is NOT applied to it: that flag is set by the web view's <video> engine (a web-player fallback that played
  // silence), and the native player decodes / passes audio through on its own. Applying it here turned every native play into
  // an AAC transcode (Fire TV, 7 Dec 2026: "Audio converted (E-AC-3 Atmos → AAC 5.1)" after one silent web fallback).
  const nc = nativeCaps();
  if (nc) return nc;
  const seen = detected ?? capsFromProbe('generic', { h264: true, aac: true });
  // an LG that refused a film's file gets it repackaged (quality/fileDirect.ts)
  const c = seen.tvEngine && fileDirectOff() ? withoutFiles(seen) : seen;
  // LG / Samsung: the Soundbar audio choice in Settings > This TV (quality/tvSound.ts)
  return applyTvSound(memAudioOff || platformAudioOff() ? withoutPlatformAudio(c) : c);
}

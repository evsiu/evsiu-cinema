// What a client can decode / pass through. Detection results are gathered in the browser
// (web/src/quality/detect.ts: MediaCapabilities.decodingInfo + canPlayType + Tizen hints) into a flat ProbeResults
// record; everything from there on is pure and unit-tested.

export type ClientClass = 'tizen' | 'apple' | 'chromium' | 'generic';

/** 8K = 7680×4320; everything else here is capped at the panel (UHD 3840, or 1920 on FHD screens). */
export const WIDTH_8K = 7680;
export const WIDTH_4K = 3840;

export interface MediaCaps {
  cls: ClientClass;
  video: {
    h264: boolean; hevc: boolean; hevcMain10: boolean; av1: boolean; vp9: boolean; maxWidth: number;
    /** H.264 / HEVC levels ×10 or Jellyfin's HEVC level number (e.g. 153 = L5.1, 183 = L6.1) */
    h264Level: number; hevcLevel: number;
  };
  hdr: { hdr10: boolean; hdr10plus: boolean; hlg: boolean; dv: boolean; /** DV only with a backward-compatible base layer (P7/8.1/8.4) */ dvRequiresFallback: boolean;
    /** the player shows a DV 8.x stream's HDR10/HDR10+/HLG/SDR base layer when it can't show DV (the Android TV app's Media3 player) */ baseLayer?: boolean };
  audio: {
    aac: boolean; opus: boolean; flac: boolean; ac3: boolean; eac3: boolean; eac3Atmos: boolean; truehd: boolean; dts: boolean; maxChannels: number;
    /** AC-4 (ATSC 3.0, Samsung) */
    ac4?: boolean;
    /** multichannel LPCM in the container */
    lpcm?: boolean;
    /** DTS-HD MA / HRA / DTS:X bitstreamed whole (not just the DTS core) */
    dtsHd?: boolean;
  };
  /** iPhone / iPad / iPod: small speakers and headphones, so audio goes out as AAC (no AC-3/E-AC-3 in HLS, which stalled Safari) */
  handheld?: boolean;
  /** an iPhone / iPod: gets H.264 only (HEVC remuxes failed with MEDIA_ERR_SRC_NOT_SUPPORTED there) at up to 1080p */
  phone?: boolean;
  /** compressed audio is bitstreamed to the TV/soundbar rather than decoded (Tizen); Safari decodes E-AC-3 itself */
  passthrough: boolean;
  /** lossless object audio (TrueHD Atmos / DTS-HD MA) can be bitstreamed */
  losslessBitstream: boolean;
  nativeHls: boolean;
  /** a TV's own web engine (LG webOS): the TV's video pipeline de-interlaces, which a desktop browser does not */
  tvEngine?: boolean;
  containers: string[];
  /** link-layer cap, e.g. Samsung TV Fast Ethernet ≈ 94 Mbps of goodput — a smart-start input only, never sent to Jellyfin */
  networkCapMbps?: number;
}

/** Named probe results (true = supported / smooth). */
export type ProbeResults = Partial<Record<
  | 'h264' | 'hevc' | 'hevcMain10' | 'av1' | 'vp9' | 'hdr10' | 'hdr10plus' | 'hlg' | 'dv'
  | 'aac' | 'opus' | 'flac' | 'ac3' | 'eac3' | 'eac3Atmos' | 'truehd' | 'dts' | 'nativeHls' | 'uhd' | 'ethernet' | 'wifi'
  | 'hevcMain8' | 'hevcL183' | 'h264L52' | 'h264L51'
  /** decodes 7680×4320 (MediaCapabilities, or Samsung productinfo 8K panel) */
  | 'uhd8k' | 'ac4' | 'lpcm'
  /** the AC-3 / E-AC-3 answer came from MediaCapabilities (not the MSE / canPlayType guess, which desktop Chrome answers yes to and then plays silence) */
  | 'dolbyMc',
  boolean
>>;

/**
 * UA tokens of WebViews / browsers that are Chromium-based but may not say "Chrome/" or "Chromium/" (Fire TV's Silk and
 * WebView builds, Android TV, webOS' own browser, other set-top boxes): AFT* is every Fire TV model (AFTMM, AFTSS, AFTKRT, AFTT, ...).
 */
const CHROMIUM_TV = /\b(AFT[A-Z0-9]{1,6}|Silk|Android ?TV|Web0S|webOS|CrKey|SMART-TV|BRAVIA|Chromium|HbbTV)\b|\bwv\)/i;

export function classifyClient(ua: string, hints: { tizen?: boolean; webkitPlaybackTarget?: boolean } = {}): ClientClass {
  if (hints.tizen || /Tizen|SMART-TV.*Samsung/i.test(ua)) return 'tizen';
  const apple = /(Macintosh|iPhone|iPad|AppleTV)/.test(ua) && /Safari/.test(ua) && !/(Chrome|Chromium|CriOS|Edg|Firefox|FxiOS)/.test(ua);
  if (apple || hints.webkitPlaybackTarget) return 'apple';
  if (/(Chrome|Chromium|Edg|CriOS)\//.test(ua) || (/Android|Linux/.test(ua) && CHROMIUM_TV.test(ua))) return 'chromium';
  return 'generic';
}

/** a class only when the User-Agent positively says what the client is (Tizen, Apple, Chromium-family); undefined for anything else, so callers keep their default */
export function classifyUserAgent(ua: string | undefined): ClientClass | undefined {
  if (!ua) return undefined;
  const c = classifyClient(ua);
  return c === 'generic' ? undefined : c;
}

/** the class a server decision should use: what the client declared (caps.cls from detectCaps / the native shell, or an explicit clientClass), else what its User-Agent says, else undefined */
export function resolveClientClass(declared: { caps?: { cls?: ClientClass } | null; clientClass?: ClientClass }, ua: string | undefined): ClientClass | undefined {
  return declared.caps?.cls ?? declared.clientClass ?? classifyUserAgent(ua);
}

/**
 * Turn probe results + client class into capabilities. Class rules encode facts the probes can't see:
 * - Samsung (Tizen): no Dolby Vision (only its HDR10 base layer plays → DV P5 must be rejected), no DTS of any kind,
 *   apps cannot bitstream TrueHD; E-AC-3 / AC-3 (incl. DD+ Atmos) pass through over eARC; HEVC Main10 4K, HDR10, HDR10+.
 *   TV Ethernet is 100 Mbps.
 * - Apple Safari: HEVC, HDR10, DV 8.1/5, E-AC-3 Atmos; no TrueHD/DTS; native HLS (fMP4).
 * - Chrome/Edge/Android: only what the probes say; AC-3/E-AC-3 only when canPlayType says so; never DV/TrueHD/DTS.
 */
export function capsFromProbe(cls: ClientClass, p: ProbeResults): MediaCaps {
  const base: MediaCaps = {
    cls,
    video: {
      h264: p.h264 ?? true, hevc: !!(p.hevc || p.hevcMain8), hevcMain10: !!((p.hevc || p.hevcMain8) && p.hevcMain10), av1: !!p.av1, vp9: !!p.vp9, maxWidth: p.uhd8k ? WIDTH_8K : p.uhd === false ? 1920 : WIDTH_4K,
      h264Level: p.h264L52 ? 52 : p.h264L51 ? 51 : 42, hevcLevel: p.hevcL183 ? 183 : p.hevcMain10 || p.hevc ? 153 : 120,
    },
    hdr: { hdr10: !!p.hdr10, hdr10plus: !!p.hdr10plus, hlg: !!p.hlg, dv: !!p.dv, dvRequiresFallback: false },
    audio: { aac: p.aac ?? true, opus: !!p.opus, flac: !!p.flac, ac3: !!p.ac3, eac3: !!p.eac3, eac3Atmos: !!p.eac3Atmos, truehd: false, dts: false, maxChannels: 6, ac4: !!p.ac4, lpcm: !!p.lpcm, dtsHd: false },
    passthrough: false,
    losslessBitstream: false,
    nativeHls: !!p.nativeHls,
    containers: ['mp4', 'm4v'],
  };
  switch (cls) {
    case 'tizen':
      return {
        ...base,
        // UHD Samsung models decode HEVC/AV1 up to 4096×2160; only 8K models decode 7680×4320 (2025 TV video spec)
        video: { h264: true, hevc: true, hevcMain10: true, av1: p.av1 ?? true, vp9: p.vp9 ?? true, maxWidth: p.uhd8k ? WIDTH_8K : WIDTH_4K, h264Level: 51, hevcLevel: p.uhd8k ? 186 : 183 },
        hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: false, dvRequiresFallback: true },
        // Samsung 2025 audio list: AC3, LPCM, AAC, HE-AAC, DD+, AC-4, Opus (MPEG-H Korea only); no TrueHD, no DTS, no FLAC
        audio: { aac: true, opus: p.opus ?? true, flac: false, ac3: true, eac3: true, eac3Atmos: true, truehd: false, dts: false, maxChannels: 8, ac4: p.ac4 ?? true, lpcm: true, dtsHd: false },
        passthrough: true,
        losslessBitstream: false,
        nativeHls: true,
        containers: ['mkv', 'mp4', 'm4v', 'ts', 'mov'],
        // the 100 Mbps port only matters on Ethernet (webapis.network.getActiveConnectionType() === ETHERNET)
        networkCapMbps: p.ethernet ? 94 : undefined,
      };
    case 'apple':
      return {
        ...base,
        video: { ...base.video, h264: true, hevc: p.hevc ?? true, hevcMain10: p.hevcMain10 ?? true, h264Level: p.h264L52 ? 52 : 51, hevcLevel: p.hevcL183 ? 183 : 153 },
        hdr: { hdr10: p.hdr10 ?? true, hdr10plus: false, hlg: p.hlg ?? true, dv: p.dv ?? true, dvRequiresFallback: false },
        audio: { aac: true, opus: !!p.opus, flac: p.flac ?? true, ac3: p.ac3 ?? true, eac3: p.eac3 ?? true, eac3Atmos: p.eac3Atmos ?? !!(p.eac3 ?? true), truehd: false, dts: false, maxChannels: 8, ac4: false, lpcm: p.lpcm ?? true, dtsHd: false },
        // Safari decodes E-AC-3 / AC-3 to PCM itself (Atmos only as spatial audio on AirPods/Apple TV), so Web Audio
        // effects work on it; it does not bitstream to an AVR
        passthrough: false,
        // false on the iPhone, which plays HLS through hls.js (web/src/player/hls.ts preferHlsJs)
        nativeHls: p.nativeHls ?? true,
        containers: ['mp4', 'm4v', 'mov'],
      };
    case 'chromium':
      return {
        ...base,
        hdr: { ...base.hdr, dv: false, hdr10plus: false },
        // Dolby only when MediaCapabilities positively proved it: desktop Chrome without a Dolby decoder says yes to the MSE
        // / canPlayType guess and then plays silence. DTS / TrueHD are never decoded by a Chromium page.
        audio: { ...base.audio, ac3: !!p.ac3 && p.dolbyMc === true, eac3: !!p.eac3 && p.dolbyMc === true, eac3Atmos: false, truehd: false, dts: false, maxChannels: 6, ac4: false, dtsHd: false },
        containers: ['mp4', 'm4v', 'webm'],
      };
    default:
      return { ...base, hdr: { hdr10: false, hdr10plus: false, hlg: false, dv: false, dvRequiresFallback: false }, audio: { ...base.audio, ac3: false, eac3: false, eac3Atmos: false }, containers: ['mp4', 'm4v'] };
  }
}

/** an LG webOS TV's web engine (the packaged LG app, or the TV's own browser) */
export const isWebOsUa = (ua: string | undefined): boolean => /\b(Web0S|webOS)\b/i.test(ua ?? '');

/**
 * LG webOS: facts the browser probes don't see. The page classifies as `chromium` (it is Chromium), but the TV's media
 * pipeline is the TV's own (LG AV format spec, webOS 6+ / 22+):
 * - every webOS TV decodes AC-3 and E-AC-3 and hands them to the TV speakers or, over (e)ARC, to the soundbar untouched (DD+ Atmos
 *   included when the TV's Digital Sound Out is Passthrough). Desktop Chrome's "Dolby only when MediaCapabilities proves it" rule
 *   would otherwise turn every Dolby track into AAC on a TV that plays Dolby natively;
 * - 4K follows the decoder: LG's MediaCapabilities often answers `smooth: false` for 4K (its web engine reports a 1920-px screen),
 *   so a supported 4K HEVC/AV1/VP9 decode is enough (a Full HD LG set says unsupported and stays at 1080p);
 * - an LG that decodes HEVC decodes Main 10 too (every model in the AV format spec). An OLED C6 said yes to 4K HEVC Main and no to Main 10, and was
 *   taken for a 1080p SDR set: the server converted every 4K HDR film for it (Harry Potter, 29 Dec 2026);
 * - HDR10 / HLG on any UHD model that decodes HEVC Main 10 (the TV switches into HDR itself from the stream's metadata);
 * - a film's file (MKV) plays as it is in the TV's own player (LG AV format spec; Jellyfin's own LG app relies on it). Repackaged, a 4K film has to fit the web engine's 50 MB, about ten seconds of it;
 * - Dolby Vision is not available to web apps: DV 8.x plays its HDR10 base layer, DV 5 (no base layer) must be converted.
 * DTS / TrueHD are never passed by webOS web apps.
 */
export function webOsCaps(c: MediaCaps, p: { supported4k: boolean; hevcMain10: boolean; hevc4k?: boolean; eac3?: boolean; ac3?: boolean }): MediaCaps {
  const uhd = p.supported4k || !!p.hevc4k;
  const hevcMain10 = p.hevcMain10 || c.video.hevc;
  const hdrOk = uhd && hevcMain10;
  // the engine saying yes to ec-3 / ac-3 is enough here (the TV, not a desktop GPU, decodes it); a TV that says no keeps AAC
  const ac3 = c.audio.ac3 || !!p.ac3;
  const eac3 = c.audio.eac3 || !!p.eac3;
  return {
    ...c,
    tvEngine: true,
    // every webOS TV decodes H.264 up to level 5.1 (LG AV format spec); a Full HD set that says no to 5.1 re-encoded 1080p files that
    // only carry a high level flag, which many do
    video: { ...c.video, maxWidth: Math.max(c.video.maxWidth, uhd ? WIDTH_4K : 1920), h264Level: Math.max(c.video.h264Level, 51), hevcMain10, hevcLevel: Math.max(c.video.hevcLevel, 153) },
    hdr: { ...c.hdr, hdr10: c.hdr.hdr10 || hdrOk, hlg: c.hdr.hlg || hdrOk, dv: false, hdr10plus: false, dvRequiresFallback: true },
    audio: { ...c.audio, ac3, eac3, eac3Atmos: eac3, maxChannels: 6, truehd: false, dts: false, dtsHd: false },
    // Dolby goes to the soundbar untouched: no Web Audio effects on it (audioEffectsAvailable)
    passthrough: ac3 || eac3,
    containers: [...c.containers, 'mkv'],
  };
}

/** a browser that gets its surround as AAC (Chrome, Firefox). Dolby goes to the system's own decoder (Safari, Edge, TVs), which folds it */
export const speakersMatter = (c: MediaCaps): boolean => (c.cls === 'chromium' || c.cls === 'generic') && !c.tvEngine && !c.audio.eac3;

/**
 * The speakers a browser counts (Web Audio's maxChannelCount): with two, or headphones, the server folds the surround itself (profile.ts
 * transcodeAudioTarget). Chrome on Linux answers 2 on a 5.1 output too (measured 23 Dec 2026), so its 2 proves nothing: a surround setup
 * must never lose its speakers to a wrong count. No answer: up to 5.1, as before.
 */
export function withSpeakers(c: MediaCaps, count: number, ua: string): MediaCaps {
  if (!speakersMatter(c)) return c;
  const two = (count === 1 || count === 2) && !(c.cls === 'chromium' && /Linux/.test(ua) && !/Android/.test(ua));
  return { ...c, audio: { ...c.audio, maxChannels: two ? 2 : 6 } };
}

/** Soundbar audio on a TV that plays in its web engine (LG webOS, Samsung Tizen): the same manual choice as the Android TV app's. */
export type TvSoundChoice = 'best' | 'dd' | 'pcm';
/**
 * best: whatever the TV passes to the soundbar (DD+ Atmos, Dolby Digital). dd: Dolby Digital 5.1 only (the NAS converts DD+ / TrueHD /
 * DTS to AC-3 5.1): what fixed the rear-speaker crackle on the Fire TV + Vizio. pcm: no bitstream at all, the TV decodes AAC itself.
 */
export function withTvSound(c: MediaCaps, choice: TvSoundChoice): MediaCaps {
  if (choice === 'best') return c;
  const audio = { ...c.audio, eac3: false, eac3Atmos: false, truehd: false, dts: false, dtsHd: false, ac4: false, ac3: choice === 'dd' && c.audio.ac3, lpcm: choice === 'pcm' ? c.audio.lpcm : false };
  return { ...c, audio, passthrough: choice === 'dd' && audio.ac3, losslessBitstream: false };
}

/**
 * The Shield-class player we hand off to for lossless audio (Jellyfin for Android TV / Kodi on an NVIDIA Shield, HDMI
 * to an AVR or eARC soundbar): bitstreams TrueHD (Atmos) and DTS-HD MA / DTS:X untouched, plus everything lossy.
 * Not a client of this app — used to explain "Send to Shield" and in the selection tests.
 */
export function shieldCaps(o: { uhd8k?: boolean } = {}): MediaCaps {
  return {
    cls: 'generic',
    video: { h264: true, hevc: true, hevcMain10: true, av1: false, vp9: true, maxWidth: o.uhd8k ? WIDTH_8K : WIDTH_4K, h264Level: 52, hevcLevel: 153 },
    hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: true, dvRequiresFallback: false },
    audio: { aac: true, opus: true, flac: true, ac3: true, eac3: true, eac3Atmos: true, truehd: true, dts: true, maxChannels: 8, ac4: false, lpcm: true, dtsHd: true },
    passthrough: true,
    losslessBitstream: true,
    nativeHls: false,
    containers: ['mkv', 'mp4', 'm4v', 'ts', 'mov'],
  };
}

/** How many simultaneous video decodes Multiview may use. */
export function multiviewMax(c: Pick<MediaCaps, 'cls' | 'tvEngine'>): number {
  return c.cls === 'tizen' || c.tvEngine ? 2 : 4;
}
/**
 * How many of those Multiview starts with: a TV begins with one moving picture, the others as stills. Samsung goes on to two when two are
 * seen to play side by side; an LG plays one media element at a time (its developer guide), a second one only takes the first one's decoder.
 */
export const multiviewStart = (c: Pick<MediaCaps, 'cls' | 'tvEngine'>): number => (c.cls === 'tizen' || c.tvEngine ? 1 : 4);

/** Audio effects (Enhance Dialogue, Reduce Loud Sounds) need decoded PCM in the page; passthrough bypasses Web Audio. */
export function audioEffectsAvailable(caps: MediaCaps, audioCodec: string | undefined, decision: 'direct' | 'remux' | 'audio-transcode' | 'transcode'): { ok: boolean; reason?: string } {
  // (Web Audio can't take a video's sound on an LG: createMediaElementSource is not supported there, and the film would go silent)
  if (caps.tvEngine) return { ok: false, reason: 'This TV plays the sound itself, so the app can’t adjust dialogue or loudness. The TV’s own sound modes (Clear Voice, Night) still work.' };
  const c = (audioCodec ?? '').toLowerCase();
  const bitstreamed = caps.passthrough && ['eac3', 'ac3', 'truehd', 'dts'].includes(c) && decision !== 'transcode';
  if (bitstreamed) return { ok: false, reason: `The ${c === 'eac3' ? 'E-AC-3' : c.toUpperCase()} track goes to your soundbar untouched (passthrough), so the app can't adjust dialogue or loudness. Your soundbar's own dialogue/night modes still work.` };
  return { ok: true };
}

/** Settings → Streaming quality: Auto (the best this device and connection play), Original (the file as it is, never lowered, not
 *  even by the remote bitrate cap), or a fixed step that caps the picture size and the bitrate (to save data or storage) */
export type StreamingQuality = 'auto' | 'original' | '2160p' | '1440p' | '1080p' | '720p' | '480p' | '360p';
export type QualityStep = Exclude<StreamingQuality, 'auto' | 'original'>;

/** the fixed steps, best first: the largest picture and the bitrate a play request may ask for (Jellyfin's own ladder, one rung each) */
export const STREAMING_QUALITY: Record<QualityStep, { label: string; maxWidth: number; maxHeight: number; maxMbps: number }> = {
  '2160p': { label: '4K', maxWidth: 3840, maxHeight: 2160, maxMbps: 40 },
  '1440p': { label: '1440p', maxWidth: 2560, maxHeight: 1440, maxMbps: 25 },
  '1080p': { label: '1080p', maxWidth: 1920, maxHeight: 1080, maxMbps: 20 },
  '720p': { label: '720p', maxWidth: 1280, maxHeight: 720, maxMbps: 8 },
  '480p': { label: '480p', maxWidth: 854, maxHeight: 480, maxMbps: 3 },
  '360p': { label: '360p', maxWidth: 640, maxHeight: 360, maxMbps: 1.5 },
};
export const QUALITY_STEPS = Object.keys(STREAMING_QUALITY) as QualityStep[];
/** every choice in menu order */
export const STREAMING_QUALITIES: StreamingQuality[] = ['auto', 'original', ...QUALITY_STEPS];
export const isQualityStep = (q: string | undefined): q is QualityStep => !!q && q in STREAMING_QUALITY;
export const qualityLabel = (q: string | undefined): string => (isQualityStep(q) ? STREAMING_QUALITY[q].label : q === 'original' ? 'Original' : 'Auto');
/** about how much data an hour of video at most uses at a step ("up to 3.6 GB an hour"); null for Auto / Original */
export function qualityDataPerHour(q: string | undefined): string | null {
  if (!isQualityStep(q)) return null;
  const gb = (STREAMING_QUALITY[q].maxMbps * 3600) / 8 / 1000;
  return gb >= 1 ? `${Math.round(gb * 10) / 10} GB` : `${Math.round(gb * 1000 / 10) * 10} MB`;
}
/** the steps a screen this wide can show (a 1080p TV gets no 4K / 1440p step: it could never look different from Auto) */
export const stepsForScreen = (maxWidth: number): QualityStep[] => QUALITY_STEPS.filter((q) => STREAMING_QUALITY[q].maxWidth <= Math.max(maxWidth, 1280) + 20);

/**
 * Apply the Streaming quality setting to one play request (audit fix: the setting used to do nothing on the web):
 * a fixed step caps the DeviceProfile's video size (so Jellyfin scales anything larger) and the max bitrate, and says so in `cap`
 * (the server trims a live channel's renditions to it); `auto` and `original` leave the device's own limits (Direct Play first),
 * and `original` also asks the server not to apply the remote bitrate cap. An explicit lower bitrate (smart start's
 * "play now at lower quality") always wins.
 */
export function applyStreamingQuality(caps: MediaCaps, quality: string | undefined, maxBitrateMbps?: number): { caps: MediaCaps; maxBitrateMbps?: number; cap?: { maxHeight: number; maxMbps: number }; original?: boolean } {
  if (!isQualityStep(quality)) return quality === 'original' ? { caps, maxBitrateMbps, original: true } : { caps, maxBitrateMbps };
  const q = STREAMING_QUALITY[quality];
  return {
    caps: { ...caps, video: { ...caps.video, maxWidth: Math.min(caps.video.maxWidth, q.maxWidth) } },
    maxBitrateMbps: Math.min(maxBitrateMbps ?? Infinity, q.maxMbps),
    cap: { maxHeight: q.maxHeight, maxMbps: q.maxMbps },
  };
}

// Capability detection: MediaCapabilities.decodingInfo (codec + HDR transfer/gamut) with canPlayType fallbacks and
// Tizen hints. Produces ProbeResults → capsFromProbe (pure, unit-tested in tests/unit/quality.test.ts).
import { capsFromProbe, classifyClient, type MediaCaps, type ProbeResults } from '../../../shared/quality/caps';
import { nativeCaps } from '../native/bridge';

let detected: MediaCaps | null = null;

type DecodeCfg = { contentType: string; width?: number; height?: number; bitrate?: number; framerate?: number; transferFunction?: string; colorGamut?: string; hdrMetadataType?: string; channels?: string; spatialRendering?: boolean };

async function decodes(cfg: DecodeCfg, kind: 'video' | 'audio'): Promise<boolean> {
  const mc = (navigator as Navigator & { mediaCapabilities?: { decodingInfo(c: unknown): Promise<{ supported: boolean }> } }).mediaCapabilities;
  try {
    if (mc) {
      const r = await mc.decodingInfo(
        kind === 'video'
          ? { type: 'media-source', video: { contentType: cfg.contentType, width: cfg.width ?? 3840, height: cfg.height ?? 2160, bitrate: cfg.bitrate ?? 20_000_000, framerate: cfg.framerate ?? 24, transferFunction: cfg.transferFunction, colorGamut: cfg.colorGamut, hdrMetadataType: cfg.hdrMetadataType } }
          : { type: 'media-source', audio: { contentType: cfg.contentType, channels: cfg.channels ?? '6', spatialRendering: cfg.spatialRendering } },
      );
      if (r.supported) return true;
    }
  } catch {
    /* fall through to canPlayType */
  }
  try {
    if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(cfg.contentType)) return !cfg.transferFunction; // MSE can't tell HDR
    return document.createElement('video').canPlayType(cfg.contentType) === 'probably' && !cfg.transferFunction;
  } catch {
    return false;
  }
}

export async function detectCaps(): Promise<MediaCaps> {
  if (detected) return detected;
  // inside the Android TV / Fire TV shell: the device's measured decode / HDR / passthrough abilities
  const nc = nativeCaps();
  if (nc) return (detected = nc);
  const tizen = !!(window as unknown as { tizen?: unknown }).tizen || /Tizen/i.test(navigator.userAgent);
  const cls = classifyClient(navigator.userAgent, { tizen, webkitPlaybackTarget: 'WebKitPlaybackTargetAvailabilityEvent' in window });
  const hevc = 'video/mp4; codecs="hvc1.2.4.L153.B0"';
  const hevcMain8 = 'video/mp4; codecs="hvc1.1.6.L153.B0"';
  const v = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodes({ contentType, ...extra }, 'video');
  const a = (contentType: string, extra: Partial<DecodeCfg> = {}) => decodes({ contentType, ...extra }, 'audio');
  const [h264, hevcOk, hevc10, av1, vp9, hdr10, hlg, dv, aac, opus, flac, ac3, eac3, eac3Atmos, hevcL183, h264L51, h264L52, hevc8k, ac4, lpcm] = await Promise.all([
    v('video/mp4; codecs="avc1.640028"', { width: 1920, height: 1080 }),
    // HEVC Main (8-bit) and Main 10 are separate capabilities; a Main-only decoder must not get 10-bit direct play
    v(hevcMain8),
    v(hevc),
    v('video/mp4; codecs="av01.0.12M.10"'),
    v('video/webm; codecs="vp09.02.51.10"'),
    v(hevc, { transferFunction: 'pq', colorGamut: 'rec2020', hdrMetadataType: 'smpteSt2086' }),
    v(hevc, { transferFunction: 'hlg', colorGamut: 'rec2020' }),
    v('video/mp4; codecs="dvh1.08.06"', { transferFunction: 'pq', colorGamut: 'rec2020' }),
    a('audio/mp4; codecs="mp4a.40.2"'),
    a('audio/webm; codecs="opus"'),
    a('audio/mp4; codecs="flac"'),
    a('audio/mp4; codecs="ac-3"'),
    a('audio/mp4; codecs="ec-3"'),
    a('audio/mp4; codecs="ec-3"', { spatialRendering: true }),
    v('video/mp4; codecs="hvc1.2.4.L183.B0"'),
    v('video/mp4; codecs="avc1.640033"', { width: 1920, height: 1080 }),
    v('video/mp4; codecs="avc1.640034"', { width: 1920, height: 1080 }),
    // 8K: HEVC Main10 level 6.1 at 7680×4320 (only 8K panels / GPUs say yes)
    v('video/mp4; codecs="hvc1.2.4.L183.B0"', { width: 7680, height: 4320, bitrate: 80_000_000 }),
    a('audio/mp4; codecs="ac-4"'),
    a('audio/wav; codecs="1"', { channels: '8' }),
  ]);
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
    h264, hevcMain8: hevcOk, hevc: hevcOk || hevc10, hevcMain10: hevc10, av1, vp9, hdr10, hdr10plus: false, hlg, dv, aac, opus, flac, ac3, eac3, eac3Atmos, hevcL183, h264L51, h264L52,
    nativeHls: !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl'),
    uhd: window.screen.width * (window.devicePixelRatio || 1) >= 3000 || cls === 'tizen',
    // 8K needs both an 8K-capable decoder and a screen that shows it (else scaling 8K→4K on the client wastes bandwidth)
    uhd8k: cls === 'tizen' ? panel8k : hevc8k && window.screen.width * (window.devicePixelRatio || 1) >= 7000,
    ac4,
    lpcm,
    wifi: tizenNet === 1 || conn?.type === 'wifi' ? true : undefined,
    ethernet: tizenNet === 3 || conn?.type === 'ethernet' ? true : undefined,
  };
  detected = capsFromProbe(cls, probe);
  (window as unknown as { __evsiuCaps: MediaCaps }).__evsiuCaps = detected;
  return detected;
}

export function currentCaps(): MediaCaps {
  return detected ?? capsFromProbe('generic', { h264: true, aac: true });
}

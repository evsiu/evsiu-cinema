import type { ClientClass, ProbeResults } from '../../shared/quality/caps';

// Representative probe results per client class (what web/src/quality/detect.ts gathers in each browser)
export const PROBES: Record<ClientClass, ProbeResults> = {
  tizen: { h264: true, hevc: true, hevcMain10: true, av1: true, vp9: true, hdr10: true, hdr10plus: true, hlg: true, aac: true, ac3: true, eac3: true, eac3Atmos: true, nativeHls: true },
  apple: { h264: true, hevc: true, hevcMain10: true, hdr10: true, hlg: true, dv: true, aac: true, ac3: true, eac3: true, eac3Atmos: true, flac: true, nativeHls: true },
  chromium: { h264: true, hevc: true, hevcMain10: true, av1: true, vp9: true, hdr10: true, hlg: true, aac: true, opus: true, flac: true },
  generic: { h264: true, aac: true },
};

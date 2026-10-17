// Display-independent decode rules (pure, unit-tested in tests/unit/r9-display-rules.test.ts).
//
// 4K: whether the client may direct-play a 3840×2160 source depends on its DECODER, not on how many pixels the screen
// has. A 1080p or 1440p monitor on a GPU that decodes 4K smoothly should get the 4K file and downscale it locally:
// that looks better than a NAS transcode to 1080p and costs the NAS nothing. Picking a smaller version when the
// network can't carry 4K is smart start's job (shared/quality/smartstart.ts), not the capability probe's.
//
// HDR: a decoder that handles PQ / HLG is enough. On an SDR screen (`dynamic-range: high` false) the browser
// tone-maps the decoded HDR frames itself; asking Jellyfin to tone-map instead would re-encode the video on the NAS.
// So the screen's dynamic range is deliberately NOT an input to the HDR capabilities.

export interface UhdProbe {
  /** screen.width × devicePixelRatio */
  screenPx: number;
  /** Samsung TV (UHD panel, platform decoder) */
  tizen?: boolean;
  /** MediaCapabilities answered for at least one 4K decode configuration */
  mediaCapabilities: boolean;
  /** any 4K (3840×2160) configuration reported `smooth` by MediaCapabilities */
  smooth4k: boolean;
  /** any 4K configuration reported `supported` (canPlayType / MSE fallback when MediaCapabilities is missing) */
  supported4k: boolean;
}

/** May this client direct-play 4K? */
export function uhdCapable(p: UhdProbe): boolean {
  if (p.tizen) return true;
  // the decoder's own answer wins, whatever the screen size
  if (p.mediaCapabilities) return p.smooth4k;
  // no MediaCapabilities (old engines): a decode that is merely "supported" may be a software path, so only assume 4K
  // where a 4K screen suggests 4K-class hardware (the pre-round-9 rule)
  return p.supported4k && p.screenPx >= 3000;
}

export interface HdrProbe {
  /** PQ (HDR10) decode reported supported by any codec the client direct-plays (HEVC Main10, AV1, VP9 profile 2) */
  pq: boolean;
  /** HLG decode reported supported by any of those codecs */
  hlg: boolean;
  /** the screen's own dynamic range (`matchMedia('(dynamic-range: high)')`) — informational only, see above */
  hdrScreen?: boolean;
}

/** HDR10 / HLG direct play: decoder support only; an SDR screen gets the browser's tone-mapping, never the NAS's. */
export function hdrDirect(p: HdrProbe): { hdr10: boolean; hlg: boolean } {
  return { hdr10: p.pq, hlg: p.hlg };
}

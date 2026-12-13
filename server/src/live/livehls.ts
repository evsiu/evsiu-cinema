// Live TV, direct path: a free channel's own HLS stream is relayed to the player by the BFF (no Jellyfin transcode).
// Jellyfin re-muxed every channel through ffmpeg into a growing EVENT playlist; free streams carry ad markers and
// timestamp jumps, so playback was choppy and stalled. The channel's own live playlist is what Safari and hls.js
// are built for. Every playlist is rewritten so its segments / keys / sub-playlists come back through this relay
// (mixed content, CORS and private-network rules stay out of the player's way).
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { isPlutoSelf } from './pluto';

export const b64u = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
export const unb64u = (s: string): string => Buffer.from(s, 'base64url').toString('utf8');

/** a relay link for an upstream URL; the suffix tells the player (and Safari) what it is */
export function relayPath(base: string, tok: string, upstream: string, kind: 'm3u8' | 'seg' = 'seg'): string {
  const u = new URL(upstream);
  const ext = kind === 'm3u8' || /\.m3u8?$/i.test(u.pathname) ? '.m3u8' : /\.(ts|m4s|mp4|aac|vtt|key)$/i.exec(u.pathname)?.[0] ?? '.ts';
  return `${base}/${tok}/${encodeUpstream(upstream)}${ext}`;
}

// Some channels use signed URLs a few KB long; base64 of those overflows the request-line limits of the proxy in front
// (HTTP 414). Long ones are kept server-side and referenced by a short id ("~" + hash).
const longUrls = new Map<string, string>();
export function encodeUpstream(upstream: string): string {
  const b = b64u(upstream);
  if (b.length <= 400) return b;
  const id = `~${createHash('sha256').update(upstream).digest('base64url').slice(0, 22)}`;
  longUrls.delete(id);
  longUrls.set(id, upstream);
  if (longUrls.size > 20_000) longUrls.delete(longUrls.keys().next().value as string);
  return id;
}
/** the upstream URL behind a relay path segment (extension already stripped); '' when an id has expired */
export function decodeUpstream(param: string): string {
  return param.startsWith('~') ? longUrls.get(param) ?? '' : unb64u(param);
}

/** loopback / private / link-local literal hosts are never relayed (SSRF) */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !isIP(h)) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    // 100.64/10 is carrier-grade NAT, and Tailscale addresses live there (the NAS and the PC answer on it)
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(h) === 6) {
    // IPv4-mapped / -compatible forms reach the IPv4 host behind them (::ffff:127.0.0.1, ::ffff:7f00:1)
    const mapped = /^(?:0*:)*(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(h)?.[1];
    if (mapped) return isPrivateHost(mapped);
    const hex = /^(?:0*:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (hex) {
      const hi = parseInt(hex[1]!, 16), lo = parseInt(hex[2]!, 16);
      return isPrivateHost(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return h === '::1' || h === '::' || h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd');
  }
  return false;
}

// our own /iptv/pluto/<id>.m3u8 address (server/src/live/pluto.ts): private by host, but it only ever stands for a Pluto stream and
// the egress fetch swaps it for Pluto's stitcher before anything leaves the server
let plutoSelfHost: string | undefined;
export function allowPlutoSelf(host: string | undefined): void { plutoSelfHost = host?.toLowerCase(); }

export function allowedUpstream(url: string): URL | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (isPrivateHost(u.hostname) && !isPlutoSelf(u, plutoSelfHost)) return null;
    return u;
  } catch {
    return null;
  }
}

/** rewrite every URI of a playlist (media lines and URI="…" attributes) to a relay link; relative URIs resolve against `base` */
export function rewritePlaylist(text: string, base: string, link: (absolute: string, isPlaylist: boolean) => string): string {
  const abs = (u: string): string | null => {
    try {
      return new URL(u, base).toString();
    } catch {
      return null;
    }
  };
  const out: string[] = [];
  let nextIsPlaylist = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) {
      out.push(line);
      continue;
    }
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) nextIsPlaylist = true;
      out.push(
        line.replace(/URI="([^"]+)"/g, (m, u: string) => {
          const a = abs(u);
          if (!a) return m;
          const isPl = line.startsWith('#EXT-X-MEDIA') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF') || /\.m3u8?(\?|$)/i.test(a);
          return `URI="${link(a, isPl)}"`;
        }),
      );
      continue;
    }
    const a = abs(line);
    out.push(a ? link(a, nextIsPlaylist || /\.m3u8?(\?|$)/i.test(a)) : line);
    nextIsPlaylist = false;
  }
  return out.join('\n');
}

/** media (never playlist) file names: an origin that labels its AES key or a segment `application/vnd.apple.mpegurl` (Pluto TV's ts_aes keys do) must not be parsed as a playlist */
const MEDIA_EXT = /\.(key|ts|aac|ac3|ec3|eac3|mp3|mp4|m4s|m4a|m4v|cmfv|cmfa|vtt|webvtt|srt|bin)$/i;
/** does this upstream answer hold a playlist? The file name decides when it says so; the content type only for names that say nothing (`/playlist?id=`) */
export const isPlaylistResponse = (pathname: string, contentType: string | null): boolean =>
  /\.m3u8?$/i.test(pathname) || (!MEDIA_EXT.test(pathname) && /mpegurl|m3u/i.test(contentType ?? ''));
/** the content type the player is handed for a media answer: a mislabelled key / segment gets a neutral one (a player that trusts the label would read it as text) */
export const mediaContentType = (pathname: string, contentType: string | null): string | null =>
  /mpegurl|m3u/i.test(contentType ?? '') && MEDIA_EXT.test(pathname) ? (/\.key$/i.test(pathname) ? 'application/octet-stream' : 'video/mp2t') : contentType;
/** the byte length a body must have, or 0 when it can't be checked: fetch() hands over the DECODED body of a gzip / br answer, whose content-length is the encoded size */
export const expectedLength = (headers: Headers): number => (headers.get('content-encoding') ? 0 : Number(headers.get('content-length')) || 0);

export const looksLikePlaylist = (_contentType: string | null, head: string): boolean => head.trimStart().startsWith('#EXTM3U'); // the body decides: an origin's empty or error page sent as mpegurl is not a playlist

/** Small in-memory segment cache: playlists trigger a read-ahead of the newest segments, so the player's request is
 *  answered from RAM (a slow origin's 1–2 s first byte no longer starves a 2–4 s segment). 64 MB, 90 s. */
export class SegmentCache {
  private ready = new Map<string, { buf: Buffer; type: string; at: number }>();
  private inflight = new Map<string, Promise<{ buf: Buffer; type: string } | null>>();
  private bytes = 0;
  constructor(private fetchSeg: (url: string) => Promise<{ buf: Buffer; type: string } | null>, private maxBytes = 64 * 1024 * 1024, private ttlMs = 90_000, private now = () => Date.now()) {}

  private evict(): void {
    const t = this.now();
    for (const [k, v] of this.ready) {
      if (t - v.at > this.ttlMs || this.bytes > this.maxBytes) {
        this.ready.delete(k);
        this.bytes -= v.buf.length;
      }
    }
  }
  /** start fetching a segment in the background (idempotent) */
  prefetch(url: string): void {
    if (this.ready.has(url) || this.inflight.has(url)) return;
    void this.load(url);
  }
  private load(url: string): Promise<{ buf: Buffer; type: string } | null> {
    const p = this.fetchSeg(url)
      .catch(() => null)
      .then((r) => {
        this.inflight.delete(url);
        if (r && r.buf.length <= 24 * 1024 * 1024) {
          this.ready.set(url, { ...r, at: this.now() });
          this.bytes += r.buf.length;
          this.evict();
        }
        return r;
      });
    this.inflight.set(url, p);
    return p;
  }
  /** cached or in-flight bytes, or null when this segment isn't being fetched */
  async get(url: string): Promise<{ buf: Buffer; type: string } | null> {
    const hit = this.ready.get(url);
    if (hit) return hit;
    const fl = this.inflight.get(url);
    return fl ? fl : null;
  }
  size(): number { return this.ready.size; }
}

/** the media (non-playlist) URIs of a rewritten-or-original media playlist, newest last */
export function segmentUrls(text: string, base: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    if (/\.m3u8?(\?|$)/i.test(l)) return [];
    try {
      out.push(new URL(l, base).toString());
    } catch { /* skip */ }
  }
  return out;
}

/**
 * Some origins list a segment in the playlist the moment it STARTS being written (CNN's restream does: the newest entry
 * answers with a few KB). Without PROGRAM-DATE-TIME we can't tell, so only playlists that carry it are trimmed: the
 * last segment is hidden while start + duration is still in the future. Playlists with 3 or fewer segments are left alone.
 */
export function dropIncompleteTail(text: string, now = Date.now()): string {
  const lines = text.split(/\r?\n/);
  let pdt: number | null = null;
  let dur = 0;
  let lastSeg = -1;
  let lastExtinf = -1;
  let tailEnd = 0;
  let segs = 0;
  lines.forEach((raw, i) => {
    const l = raw.trim();
    const m = /^#EXT-X-PROGRAM-DATE-TIME:(.+)$/.exec(l);
    if (m) pdt = Date.parse(m[1]!);
    else if (l.startsWith('#EXTINF:')) { dur = parseFloat(l.slice(8)) * 1000 || 0; lastExtinf = i; }
    else if (l && !l.startsWith('#')) {
      segs++;
      lastSeg = i;
      if (pdt !== null) { tailEnd = pdt + dur; pdt += dur; } else tailEnd = 0;
    }
  });
  if (segs <= 3 || lastSeg < 0 || lastExtinf < 0 || !tailEnd || tailEnd <= now + 500) return text;
  // drop the tail's EXTINF (and any tag lines directly above it that belong to it) and its URI
  const keep = lines.filter((_, i) => i < lastExtinf || (i > lastSeg));
  return keep.join('\n');
}

/** a segment that is a stitched-in ad rather than the programme: Pluto's server-side ad insertion names them `…_ad%2F720p%2F…` / `…_ad/720p/…`; `/ads/` path parts are the common generic form */
const AD_SEGMENT = /[_/%](?:5F)?ad(?:%2F|\/)\d{3,4}p|\/ads?\//i;

/** insert `#EXT-X-EVSIU-AD` before every segment `isAd(absoluteUrl, index)` says is an ad */
/** `isAd` may return attributes (`OFFSET=2.400,END=5.000`: the splice lies that many seconds into the segment) instead of true */
export function tagSegments(text: string, base: string, isAd: (abs: string, idx: number) => boolean | string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let pending: string[] = [];
  let any = false;
  let idx = 0;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line && !line.startsWith('#')) {
      let abs = line;
      try { abs = new URL(line, base).toString(); } catch { /* keep as is */ }
      const ad = isAd(abs, idx++);
      if (ad) { any = true; out.push(typeof ad === 'string' && ad ? `#EXT-X-EVSIU-AD:${ad}` : '#EXT-X-EVSIU-AD', ...pending); } else out.push(...pending);
      pending = [];
      out.push(line);
    } else if (line.startsWith('#EXTINF')) {
      pending.push(line);
    } else if (pending.length) {
      pending.push(line); // tags between EXTINF and the URI (byte ranges, keys) stay with their segment
    } else out.push(line);
  }
  out.push(...pending);
  return any ? out.join('\n') : text;
}

/** media segments of a playlist, in order: absolute URL and EXTINF duration */
export function playlistSegments(text: string, base: string): { url: string; dur: number }[] {
  const out: { url: string; dur: number }[] = [];
  let dur = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) dur = Number.parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith('#')) {
      try { out.push({ url: new URL(line, base).toString(), dur }); } catch { /* skip */ }
      dur = 0;
    }
  }
  return out;
}

export const HAS_MARKERS = /#EXT-X-CUE-OUT|#EXT-X-CUE-IN|SCTE35-(OUT|IN)=|#EXT-OATCLS-SCTE35|#EXT-X-EVSIU-AD/i;

/**
 * Tag every stitched-in ad segment of a media playlist with `#EXT-X-EVSIU-AD`, so a player (whichever engine, wherever the
 * segment sits in the window) can see exactly where the channel's own ad break starts and ends. Playlists that already carry
 * CUE-OUT/CUE-IN or SCTE-35 date ranges are left alone: those markers say it already.
 */
export function markAdSegments(text: string, base: string): string {
  if (HAS_MARKERS.test(text)) return text;
  return tagSegments(text, base, (abs) => AD_SEGMENT.test(abs));
}

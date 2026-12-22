// How each language of a multi-language HLS play is made (audiohls.ts): copied out of the file untouched when the device plays it, else
// converted. Until 22 Dec 2026 every language was converted, the original one included: a Dolby Digital Plus Atmos track lost its Atmos
// on an LG TV as soon as the file had a second language, and an AAC or Dolby Digital track was encoded a second time for nothing.
//
// All languages of one play share one codec: the players (hls.js, Media3) build the sound buffer from the master playlist's CODECS, so a
// switch never has to change it. The codec is the picked track's own where it can be copied, else the device's conversion target.
import type { MediaCaps } from '../../../shared/quality/caps';
import { transcodeAudioTarget } from '../../../shared/quality/profile';
import type { AudioCodec } from './audiohls';

export interface PlanTrack {
  index: number;
  codec: string;
  profile?: string | null;
  channels?: number | null;
  sampleRate?: number | null;
  bitDepth?: number | null;
}

export interface RenditionPlan {
  codec: AudioCodec;
  /** FLAC only: every language at the same depth. An older engine (Chromium 85: Samsung's 2022 TVs) stops for good when a switch changes it */
  bits?: 16 | 24;
  tracks: Map<number, { copy: boolean; channels: number }>;
}

const LOSSLESS = /^(flac|alac|truehd|mlp|pcm_.*|lpcm)$/;

/**
 * @param maxChannels what a conversion may have on this device (at most 5.1)
 * @param carry the codecs Jellyfin's own remux may copy for this device (the stream URL's AudioCodec list)
 * @param container the file's container: only Matroska tracks are copied (their timestamps are the film's own; an MP4 track has an edit
 *   list and a TS track its own clock, which a copy would not follow)
 */
export function planRenditions(tracks: PlanTrack[], selected: number, caps: MediaCaps, o: { maxChannels: number; carry: string[]; container?: string | null }): RenditionPlan {
  const target = transcodeAudioTarget(caps).codec;
  const max = Math.max(1, Math.min(6, o.maxChannels));
  const name = (t: PlanTrack) => t.codec.toLowerCase();
  const lossless = (t: PlanTrack) => LOSSLESS.test(name(t)) || (name(t).startsWith('dts') && /hd ma/i.test(t.profile ?? ''));
  const mkv = (o.container ?? '').toLowerCase().split(',').some((c) => c === 'mkv' || c === 'matroska');
  // whole frames per piece (audiohls.ts SEG_SEC) only at 48 kHz: 120 Dolby or 180 AAC frames
  const copyable = (t: PlanTrack): boolean => {
    if (!mkv || t.sampleRate !== 48_000 || !o.carry.includes(name(t))) return false;
    const ch = t.channels ?? 0;
    if (name(t) === 'aac') return ch > 0 && ch <= max && (t.profile ?? '').toUpperCase() === 'LC';
    return (name(t) === 'ac3' || name(t) === 'eac3') && ch > 0 && ch <= Math.max(max, caps.audio.maxChannels);
  };
  const sel = tracks.find((t) => t.index === selected);
  let codec: AudioCodec = target;
  if (sel && copyable(sel) && name(sel) !== 'aac') codec = name(sel) as AudioCodec;
  // (AAC only when no other language loses its surround to it: a Dolby receiver gets 5.1 as Dolby alone)
  else if (sel && copyable(sel) && tracks.every((t) => name(t) === 'aac' || (t.channels ?? 6) <= 2)) codec = 'aac';
  // a lossless stereo track (anime, concerts) stays lossless in a browser. Surround does not: at 3 to 5 Mbps it overfills the browser's
  // sound buffer (12 MB in Chrome) on a long look-ahead
  else if (sel && lossless(sel) && target === 'aac' && o.carry.includes('flac') && tracks.every((t) => (t.channels ?? 2) <= 2)) codec = 'flac';
  const layout = (ch: number): number => {
    const n = Math.min(max, ch);
    return n >= 5 ? 6 : n >= 2 ? 2 : 1;
  };
  return {
    codec,
    ...(codec === 'flac' ? { bits: tracks.some((t) => lossless(t) && (t.bitDepth ?? 24) > 16) ? (24 as const) : (16 as const) } : {}),
    tracks: new Map(tracks.map((t) => {
      const copy = codec === name(t) && copyable(t);
      return [t.index, { copy, channels: copy ? t.channels! : layout(t.channels || 2) }];
    })),
  };
}

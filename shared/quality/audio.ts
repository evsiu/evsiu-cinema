// Best-available audio track per device. Jellyfin picks the default/first track unless AudioStreamIndex is sent, so
// the BFF chooses explicitly:
//   1. language preference wins first (the profile's audio language, then the item's original language), and
//      commentary / descriptive tracks are never chosen automatically;
//   2. among the tracks in that language, the best one this device can play WITHOUT conversion, ranked
//        object audio  TrueHD Atmos > DTS:X > DD+ Atmos (E-AC-3 JOC)
//        lossless      DTS-HD MA ≈ TrueHD ≈ FLAC ≈ LPCM (7.1 before 5.1)
//        lossy         DTS-HD HRA > DTS > E-AC-3 > AC-4 > AC-3 > Opus > AAC > MP3
//      (an Atmos track on a device that only plays the bed, e.g. DD+ Atmos on Chrome's plain E-AC-3, counts as its bed);
//   3. if nothing in that language plays directly, the track that converts best (Jellyfin transcodes it to E-AC-3 5.1
//      on passthrough devices, AAC elsewhere — more channels and a lossless source are better inputs).
// Pure and unit-tested (tests/unit/audio.test.ts).
import type { MediaCaps } from './caps';
import { variantFit, VARIANTS } from '../langvariant';
import { trackVariant } from '../langdetect';

export type AudioFormat =
  | 'truehd-atmos' | 'dtsx' | 'eac3-atmos' | 'truehd' | 'dts-hd-ma' | 'flac' | 'lpcm' | 'dts-hd-hra' | 'dts' | 'eac3' | 'ac4' | 'ac3' | 'opus' | 'aac' | 'mp3' | 'mp2' | 'alac' | 'other';

export interface AudioTrackInfo {
  /** Jellyfin MediaStream.Index (what AudioStreamIndex refers to) */
  index: number;
  codec: string;
  /** Jellyfin MediaStream.Profile, e.g. "Dolby TrueHD + Dolby Atmos", "DTS-HD MA + DTS:X", "Dolby Digital Plus + Dolby Atmos" */
  profile?: string;
  channels: number;
  language?: string;
  title?: string;
  isDefault?: boolean;
  /** dialect / regional variant ('zh-yue', 'es-419'; shared/langdetect.ts), set by audioTracksFromStreams */
  variant?: string;
}

// lang2 / lang3 live in shared/lang-codes.ts (small, on the first-load path); re-exported for the audio code's callers
export { lang2, lang3 } from '../lang-codes';
import { lang3 } from '../lang-codes';

export function classifyAudio(t: Pick<AudioTrackInfo, 'codec' | 'profile' | 'title'>): AudioFormat {
  const c = t.codec.toLowerCase();
  const p = `${t.profile ?? ''} ${t.title ?? ''}`.toLowerCase();
  const atmos = /atmos/.test(p);
  if (c === 'truehd' || c === 'mlp') return atmos ? 'truehd-atmos' : 'truehd';
  if (c === 'dts' || c === 'dca' || c.startsWith('dts')) {
    if (/dts:x|dts-x|dtsx/.test(p)) return 'dtsx';
    if (/hd ma|hd-ma|master audio|dts-hd ma/.test(p)) return 'dts-hd-ma';
    if (/hra|high res/.test(p)) return 'dts-hd-hra';
    // DTS Express (a disc's low-rate second sound track) has no DTS core inside: a DTS decoder or receiver plays nothing
    if (/express|lbr/.test(p)) return 'other';
    return 'dts';
  }
  if (c === 'eac3' || c === 'ec-3' || c === 'ec3') return atmos || /joc/.test(p) ? 'eac3-atmos' : 'eac3';
  if (c === 'ac4' || c === 'ac-4') return 'ac4';
  if (c === 'ac3' || c === 'ac-3') return 'ac3';
  if (c === 'alac') return 'alac';
  if (c === 'flac') return 'flac';
  // a Blu-ray / DVD LPCM track is packed in its own way, which no player here unpacks: converted (losslessly read by the server)
  if (c === 'pcm_bluray' || c === 'pcm_dvd') return 'other';
  if (c.startsWith('pcm') || c === 'lpcm') return 'lpcm';
  if (c === 'opus') return 'opus';
  if (c === 'aac') return 'aac';
  if (c === 'mp3') return 'mp3';
  if (c === 'mp2') return 'mp2';
  return 'other';
}

/** Quality rank (higher is better). Object audio > lossless > lossy; lossless formats are equal by design. */
export const AUDIO_RANK: Record<AudioFormat, number> = {
  'truehd-atmos': 100,
  dtsx: 96,
  'eac3-atmos': 90,
  truehd: 80,
  'dts-hd-ma': 80,
  flac: 80,
  lpcm: 80,
  'dts-hd-hra': 62,
  dts: 58,
  eac3: 52,
  ac4: 50,
  ac3: 46,
  opus: 40,
  aac: 36,
  alac: 80,
  mp3: 20,
  mp2: 20,
  other: 10,
};

const AUDIO_LABEL: Record<AudioFormat, string> = {
  'truehd-atmos': 'TrueHD Atmos', dtsx: 'DTS:X', 'eac3-atmos': 'Dolby Digital Plus Atmos', truehd: 'TrueHD', 'dts-hd-ma': 'DTS-HD MA', flac: 'FLAC', lpcm: 'LPCM',
  'dts-hd-hra': 'DTS-HD HRA', dts: 'DTS', eac3: 'Dolby Digital Plus', ac4: 'AC-4', ac3: 'Dolby Digital', opus: 'Opus', aac: 'AAC', mp3: 'MP3', mp2: 'MP2', alac: 'Apple Lossless', other: 'Audio',
};

/**
 * What this device does with a format, as it is in the file: 'bitstream' (sent compressed to the TV/AVR, which decodes
 * it — keeps Atmos/DTS:X objects), 'decode' (decoded in the device), or null (Jellyfin must convert it).
 * The returned `as` is what is actually heard: DTS:X on a DTS-only (core) device plays as DTS; DD+ Atmos on a device
 * without Atmos plays as its 5.1/7.1 bed.
 */
export function deviceHandles(caps: MediaCaps, f: AudioFormat, channels = 6): { mode: 'bitstream' | 'decode'; as: AudioFormat } | null {
  const a = caps.handheld ? { ...caps.audio, ac3: false, eac3: false } : caps.audio; // iPhone, iPad: stereo AAC from the server (profile.ts)
  // an LG opens the file in its own player, which takes neither FLAC nor Opus (profile.ts tvFile); with a Dolby copy in the file, that one plays as it is
  const lgFile = !!caps.tvEngine && (a.ac3 || a.eac3);
  const how = (ok: boolean, as: AudioFormat = f) => (ok ? { mode: caps.passthrough || caps.losslessBitstream ? ('bitstream' as const) : ('decode' as const), as } : null);
  switch (f) {
    case 'truehd-atmos':
      return a.truehd ? { mode: caps.losslessBitstream ? 'bitstream' : 'decode', as: caps.losslessBitstream ? 'truehd-atmos' : 'truehd' } : null;
    case 'truehd':
      return a.truehd ? { mode: caps.losslessBitstream ? 'bitstream' : 'decode', as: 'truehd' } : null;
    case 'dtsx':
      if (a.dtsHd && caps.losslessBitstream) return { mode: 'bitstream', as: 'dtsx' };
      return a.dts ? how(true, 'dts') : null; // the DTS core inside
    case 'dts-hd-ma':
    case 'dts-hd-hra':
      if (a.dtsHd && caps.losslessBitstream) return { mode: 'bitstream', as: f };
      return a.dts ? how(true, 'dts') : null;
    case 'dts':
      return a.dts ? how(true) : null;
    case 'eac3-atmos':
      return a.eac3 ? how(true, a.eac3Atmos ? 'eac3-atmos' : 'eac3') : null;
    case 'eac3':
      return a.eac3 ? how(true) : null;
    case 'ac4':
      return a.ac4 ? how(true) : null;
    case 'ac3':
      return a.ac3 ? how(true) : null;
    case 'flac':
      return a.flac && !lgFile && channels <= Math.max(2, a.maxChannels) ? { mode: 'decode', as: 'flac' } : null;
    case 'lpcm':
      return a.lpcm && channels <= Math.max(2, a.maxChannels) ? { mode: 'decode', as: 'lpcm' } : null;
    case 'opus':
      return a.opus && !lgFile ? { mode: 'decode', as: 'opus' } : null;
    case 'aac':
      return a.aac ? { mode: 'decode', as: 'aac' } : null;
    case 'mp3':
      return { mode: 'decode', as: 'mp3' };
    // mp2 and alac: no decoder on Android TV boxes, Samsung or in browsers (silence): the server converts them
    default:
      return null;
  }
}

const isCommentary = (t: AudioTrackInfo) => /commentary|descriptive|audio description|\bad\b|isolated score|kommentar/i.test(t.title ?? '');

export interface AudioPick {
  index: number;
  format: AudioFormat;
  /** what is heard after the device's handling ('as' of deviceHandles), or the format Jellyfin converts to */
  heard: AudioFormat;
  mode: 'bitstream' | 'decode' | 'convert';
  reason: string;
}

/**
 * Choose the audio track. `languages`: preference order (ISO 639-1/2), e.g. the profile's audio language then the
 * original language. Returns undefined when the item has no audio.
 */
export function pickAudioTrack(tracks: AudioTrackInfo[], caps: MediaCaps, o: { languages?: string[]; carry?: HlsCarry } = {}): AudioPick | undefined {
  if (!tracks.length) return undefined;
  // English by default: it is the last preference before the file's own default track
  const prefs = [...(o.languages ?? []), 'en'].filter((l) => lang3(l) !== 'und');
  const main = tracks.filter((t) => !isCommentary(t));
  const pool0 = main.length ? main : tracks;
  const variantOf = (t: AudioTrackInfo) => t.variant;
  // 1. language: the first preferred language that has a track; else the default track's language; else everything. A dialect wish
  //    ('zh-yue') takes that dialect first, then a Chinese track that doesn't say which; never Mandarin for Cantonese
  let pool: AudioTrackInfo[] | null = null;
  for (const want of prefs) {
    const l = lang3(want);
    const w = VARIANTS[want.toLowerCase()] ? want.toLowerCase() : undefined;
    const fits = pool0.filter((t) => lang3(t.language) === l).map((t) => ({ t, f: variantFit(w, variantOf(t)) }));
    const top = Math.max(0, ...fits.map((x) => x.f));
    if (top > 0) {
      pool = fits.filter((x) => x.f === top).map((x) => x.t);
      break;
    }
  }
  // no preference matched (or none set): the default track's language — never a better-sounding track in another
  // language (a Spanish AAC is not "better" than the English original that needs converting)
  if (!pool) {
    const def = pool0.find((t) => t.isDefault) ?? pool0[0];
    pool = pool0.filter((t) => lang3(t.language) === lang3(def.language) && variantOf(t) === variantOf(def));
  }
  // 2. best directly playable
  const scored = pool.map((t) => {
    const f = classifyAudio(t);
    const h0 = deviceHandles(caps, f, t.channels);
    const h = h0 && (!o.carry || carried(t, o.carry)) ? h0 : null;
    return { t, f, h, score: h ? AUDIO_RANK[h.as] * 100 + Math.min(16, t.channels) + (t.isDefault ? 0.5 : 0) : -1 };
  });
  const playable = scored.filter((x) => x.h).sort((a, b) => b.score - a.score || a.t.index - b.t.index);
  if (playable.length) {
    const b = playable[0];
    const lost = AUDIO_RANK[b.f] > AUDIO_RANK[b.h!.as];
    return {
      index: b.t.index, format: b.f, heard: b.h!.as, mode: b.h!.mode,
      reason: `${AUDIO_LABEL[b.f]} ${channelsLabel(b.t.channels)}${b.h!.mode === 'bitstream' ? ' bitstreamed to the TV / receiver' : ' decoded on this device'}${lost ? ` (heard as ${AUDIO_LABEL[b.h!.as]})` : ''}`,
    };
  }
  // 3. nothing plays as is: the best source for Jellyfin's conversion (lossless/object first, then channels)
  const conv = scored.sort((a, b) => AUDIO_RANK[b.f] * 100 + Math.min(16, b.t.channels) - (AUDIO_RANK[a.f] * 100 + Math.min(16, a.t.channels)) || a.t.index - b.t.index)[0];
  // (the same choice as profile.ts transcodeAudioTarget)
  const to: AudioFormat = caps.handheld ? 'aac' : caps.audio.eac3 ? 'eac3' : caps.audio.ac3 && caps.passthrough ? 'ac3' : 'aac';
  return { index: conv.t.index, format: conv.f, heard: to, mode: 'convert', reason: `${AUDIO_LABEL[conv.f]} isn't playable here, so Jellyfin converts it to ${AUDIO_LABEL[to]} ${to !== 'aac' ? '5.1' : caps.audio.maxChannels >= 6 && !caps.handheld ? '5.1' : 'stereo'}` };
}

/**
 * What a remux / transcode (HLS) carries as is: the codecs of the transcode URL's AudioCodec list, up to its channel
 * count. A track outside it is converted by Jellyfin even when the device could bitstream it from the file (HLS has no
 * TrueHD / DTS), so with `carry` set such a track no longer counts as playable: a same-language track that is carried
 * (the disc's own Dolby Digital 5.1) wins over converting TrueHD 7.1 to 5.1.
 */
export interface HlsCarry {
  codecs: string[];
  maxChannels?: number;
}

const codecFamily = (c: string) => {
  const x = c.toLowerCase();
  return x === 'ec-3' || x === 'ec3' ? 'eac3' : x === 'ac-3' ? 'ac3' : x === 'dca' ? 'dts' : x === 'mlp' ? 'truehd' : x;
};

const carried = (t: AudioTrackInfo, c: HlsCarry) => c.codecs.map(codecFamily).includes(codecFamily(t.codec)) && (!c.maxChannels || t.channels <= c.maxChannels);

/** the HlsCarry of a Jellyfin transcode URL (undefined when the URL names no audio codecs) */
export function hlsCarryOf(url: string | null | undefined): HlsCarry | undefined {
  const q = new URLSearchParams((url ?? '').split('?')[1] ?? '');
  const codecs = (q.get('AudioCodec') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!codecs.length) return undefined;
  const n = Number(q.get('AudioChannels') ?? q.get('TranscodingMaxAudioChannels') ?? q.get('MaxAudioChannels'));
  return { codecs, maxChannels: Number.isFinite(n) && n > 0 ? n : undefined };
}

const channelsLabel = (ch: number) => (ch >= 8 ? '7.1' : ch >= 6 ? '5.1' : ch === 2 ? '2.0' : ch === 1 ? 'mono' : `${ch}ch`);

/** Jellyfin MediaStreams → AudioTrackInfo[] */
/**
 * The audio tracks worth listing: one per language. A file often carries the same language twice (Spider-Man: TrueHD Atmos 7.1 and a
 * Dolby Digital 5.1 copy); on any one device only one of them is the better listen, so the other is hidden instead of showing
 * "English 1" / "English 2". `keep` (the track playing now) always stays; otherwise the track pickAudioTrack would choose for that
 * language on this device stays. Commentary / described-audio tracks are never merged: each is its own choice.
 */
export function distinctAudioTracks(tracks: AudioTrackInfo[], caps: MediaCaps, o: { keep?: number; carry?: HlsCarry } = {}): Set<number> {
  const keep = new Set<number>();
  const groups = new Map<string, AudioTrackInfo[]>();
  for (const t of tracks) {
    const l = lang3(t.language ?? '');
    if (isCommentary(t) || !l || l === 'und') {
      keep.add(t.index);
      continue;
    }
    // Mandarin and Cantonese (Latin American and Spain Spanish...) are two choices, not two copies of one
    const v = t.variant;
    const key = v ?? l;
    const g = groups.get(key) ?? [];
    g.push(t);
    groups.set(key, g);
  }
  for (const [key, g] of groups) {
    if (g.length === 1) keep.add(g[0]!.index);
    else if (o.keep !== undefined && g.some((t) => t.index === o.keep)) keep.add(o.keep);
    else keep.add(pickAudioTrack(g, caps, { languages: [key], carry: o.carry })?.index ?? g[0]!.index);
  }
  return keep;
}

/** a short, plain name for a track's sound, for telling two tracks in one language apart: "Dolby Atmos", "Dolby Digital 5.1", "Stereo" */
export function soundName(t: Pick<AudioTrackInfo, 'codec' | 'profile' | 'channels' | 'title'>): string {
  const c = (t.codec ?? '').toLowerCase();
  const ch = t.channels >= 8 ? '7.1' : t.channels >= 6 ? '5.1' : t.channels === 2 ? 'Stereo' : t.channels === 1 ? 'Mono' : `${t.channels} channels`;
  if (/atmos/i.test(`${t.profile ?? ''} ${t.title ?? ''}`)) return 'Dolby Atmos';
  if (/dts:?x/i.test(`${t.profile ?? ''} ${t.title ?? ''}`)) return 'DTS:X';
  const name = c === 'truehd' ? 'Dolby TrueHD' : c === 'eac3' ? 'Dolby Digital Plus' : c === 'ac3' ? 'Dolby Digital' : c.startsWith('dts') ? 'DTS' : c === 'flac' || c.startsWith('pcm') ? 'Lossless' : '';
  return name ? (ch === 'Stereo' || ch === 'Mono' ? `${name} ${ch === 'Mono' ? 'Mono' : '2.0'}` : `${name} ${ch}`) : ch;
}

export function audioTracksFromStreams(streams: { Type?: string | null; Index?: number; Codec?: string | null; Profile?: string | null; Channels?: number | null; Language?: string | null; Title?: string | null; DisplayTitle?: string | null; IsDefault?: boolean }[]): AudioTrackInfo[] {
  return streams
    .filter((s) => s.Type === 'Audio' && typeof s.Index === 'number')
    .map((s) => {
      const title = [s.Title, s.DisplayTitle].filter(Boolean).join(' ') || undefined;
      const variant = trackVariant(s.Language, title, 'audio');
      return { index: s.Index!, codec: s.Codec ?? '', profile: s.Profile ?? undefined, channels: s.Channels ?? 2, language: s.Language ?? undefined, title, isDefault: !!s.IsDefault, ...(variant ? { variant } : {}) };
    });
}

// Jellyfin DeviceProfile per client class. Types mirror @jellyfin/sdk's DeviceProfile (string-literal enums), and
// tests/contract/profile-sdk.test.ts assigns the output to the SDK type so tsc proves the shape matches.
import { WIDTH_4K, type MediaCaps } from './caps';
import { classifyAudio, deviceHandles, type AudioTrackInfo } from './audio';

type DlnaType = 'Audio' | 'Video';
type CondType = 'Equals' | 'NotEquals' | 'LessThanEqual' | 'GreaterThanEqual' | 'EqualsAny';
type CondProp = 'AudioChannels' | 'Width' | 'Height' | 'VideoBitDepth' | 'VideoRangeType' | 'VideoProfile' | 'VideoLevel' | 'VideoBitrate' | 'IsSecondaryAudio' | 'IsInterlaced' | 'AudioProfile';

export interface ProfileCondition { Condition: CondType; Property: CondProp; Value: string; IsRequired: boolean }
export interface DirectPlayProfile { Container: string; Type: DlnaType; VideoCodec?: string; AudioCodec?: string }
export interface TranscodingProfile {
  Container: string; Type: DlnaType; VideoCodec: string; AudioCodec: string; Protocol: 'hls' | 'http'; Context: 'Streaming' | 'Static';
  MaxAudioChannels: string; MinSegments: number; SegmentLength: number; BreakOnNonKeyFrames: boolean; CopyTimestamps?: boolean; EnableSubtitlesInManifest?: boolean;
}
export interface CodecProfile { Type: 'Video' | 'VideoAudio' | 'Audio'; Codec: string; Conditions: ProfileCondition[]; ApplyConditions?: ProfileCondition[] }
export interface SubtitleProfile { Format: string; Method: 'Encode' | 'Embed' | 'External' | 'Hls' | 'Drop' }
export interface DeviceProfileOut {
  Name: string;
  MaxStreamingBitrate: number;
  MaxStaticBitrate: number;
  MusicStreamingTranscodingBitrate: number;
  DirectPlayProfiles: DirectPlayProfile[];
  TranscodingProfiles: TranscodingProfile[];
  CodecProfiles: CodecProfile[];
  SubtitleProfiles: SubtitleProfile[];
}

/** Jellyfin VideoRangeType values (10.11). */
const RANGES = {
  sdr: ['SDR'],
  hdr10: ['HDR10'],
  hdr10plus: ['HDR10Plus'],
  hlg: ['HLG'],
  dvWithFallback: ['DOVIWithHDR10', 'DOVIWithHDR10Plus', 'DOVIWithHLG', 'DOVIWithSDR', 'DOVIWithEL', 'DOVIWithELHDR10Plus'],
  dvOnly: ['DOVI'], // profile 5: no backward-compatible layer → green/purple pictures if decoded as HDR10
} as const;

/**
 * Ranges a client direct-plays, following jellyfin-web's browserDeviceProfile.js (10.11):
 * - Samsung (Tizen ≥ 3) has no Dolby Vision decoder but safely shows the base layer, so DV with an HDR10/HDR10+/HLG/SDR
 *   base — and profile 7 (EL) / "DOVIInvalid" streams, whose base layer is HDR10 — are advertised to avoid a remux.
 * - The Android TV app (`baseLayer`) gets the same for DV 8.x (not profile 7): Media3 decodes the HEVC base layer.
 * - Other HDR10 clients without DV get no DOVI* ranges (Jellyfin strips the DV layer while remuxing).
 * - DV-capable clients: profile 8.x always; profile 5 (DOVI) only without `dvRequiresFallback`.
 */
export function allowedRanges(c: MediaCaps): string[] {
  const tizen = c.cls === 'tizen';
  // Media3 (Android TV app) decodes DV 8.x on the HEVC decoder when the display has no DV: the HDR10 picture with its HDR10+
  // metadata, untouched. Without this the server remuxed those files to strip DV, and a remux turned TrueHD into E-AC-3.
  // Profile 7 (EL) stays Tizen-only: Media3 has no HEVC fallback for it.
  const base = tizen || !!c.hdr.baseLayer;
  const r: string[] = [...RANGES.sdr];
  // (only next to an HDR range: Jellyfin reads "SDR and nothing else" as "never copy HDR", and with a second entry in the list it copied
  // every Dolby Vision file's HDR10 picture to an SDR TV as it was, grey and dim, instead of converting it)
  if (base && (c.hdr.hdr10 || c.hdr.hlg)) r.push('DOVIWithSDR');
  if (c.hdr.hdr10) {
    r.push('HDR10', 'HDR10Plus'); // HDR10+ plays as HDR10 on HDR10-only displays
    if (base) r.push('DOVIWithHDR10', 'DOVIWithHDR10Plus');
    if (tizen) r.push('DOVIWithEL', 'DOVIWithELHDR10Plus', 'DOVIInvalid');
  }
  if (c.hdr.hlg) {
    r.push('HLG');
    if (base) r.push('DOVIWithHLG');
  }
  if (c.hdr.dv) {
    if (!c.hdr.dvRequiresFallback) r.push('DOVI');
    r.push('DOVIWithHDR10', 'DOVIWithHLG', 'DOVIWithSDR', 'DOVIWithHDR10Plus');
  }
  return [...new Set(r)];
}

/** the widest / tallest picture sent as it is. A 4K decoder takes the cinema width too (4096: HEVC level 5 and up is 4096×2176), and a
 *  1080p picture is often stored 1088 lines high: neither is a reason to re-encode a film */
export const decodeWidth = (maxWidth: number): number => (maxWidth === WIDTH_4K ? 4096 : maxWidth);
export const decodeHeight = (maxWidth: number): number => Math.ceil((maxWidth * 9) / 16 / 16) * 16;

const join = (xs: (string | false | undefined)[]) => xs.filter(Boolean).join(',');

function videoCodecs(c: MediaCaps): string {
  return join(['h264', c.video.hevc && 'hevc', c.video.av1 && 'av1', c.video.vp9 && 'vp9']);
}

export function directAudioCodecs(c: MediaCaps): string {
  return join([
    'aac', 'mp3', !c.handheld && c.audio.ac3 && 'ac3', !c.handheld && c.audio.eac3 && 'eac3', c.audio.ac4 && 'ac4', c.audio.opus && 'opus', c.audio.flac && 'flac',
    c.audio.lpcm && 'pcm_s16le', c.audio.lpcm && 'pcm_s24le',
    c.audio.truehd && 'truehd', c.audio.dts && 'dts', c.audio.dts && 'dca',
  ]);
}

/**
 * Audio codec Jellyfin should convert unsupported audio to: E-AC-3 5.1 where it passes through (keeps it surround);
 * Dolby Digital (AC-3) 5.1 where only that passes through (the Android TV shell's "Soundbar audio: Dolby Digital 5.1",
 * for soundbars whose rear speakers crackle with DD+ / Atmos); else AAC.
 */
export function transcodeAudioTarget(c: MediaCaps): { codec: 'eac3' | 'ac3' | 'aac'; channels: number } {
  if (c.handheld) return { codec: 'aac', channels: 2 };
  if (c.audio.eac3) return { codec: 'eac3', channels: 6 };
  if (c.audio.ac3 && c.passthrough) return { codec: 'ac3', channels: 6 };
  // two speakers or headphones: the server folds the surround (audiohls.ts FOLD_STEREO). A browser's own fold is 5.5 dB too quiet
  // (Firefox) or passes full scale in loud scenes (Chrome), and neither can be corrected from the page
  // (the TV app keeps 5.1 whatever its box counts: a surround setup must never lose its speakers to a wrong count, and Android folds it)
  return { codec: 'aac', channels: (c.cls === 'chromium' || c.cls === 'generic') && (c.audio.maxChannels > 2 || c.hdr.baseLayer) ? 6 : 2 };
}

/** what an LG plays out of an MKV: there the TV's own player opens the file, so it is LG's list for it, not what the web engine decodes in a media source */
export const tvFile = (c: MediaCaps): { video: string[]; audio: string[] } => ({
  video: ['h264', ...(c.video.hevc ? ['hevc'] : [])],
  audio: ['aac', 'mp3', ...(c.audio.ac3 ? ['ac3'] : []), ...(c.audio.eac3 ? ['eac3'] : [])],
});

export function buildDeviceProfile(c: MediaCaps, opts: { maxBitrate?: number; name?: string; burnInSubtitles?: boolean } = {}): DeviceProfileOut {
  // Only an explicit choice ("Play now at lower quality") lowers the bitrate. The TV's 100 Mbps port is NOT a
  // MaxStreamingBitrate: Jellyfin would answer a 65 Mbps remux with a full video transcode. Smart start handles it.
  const cap = opts.maxBitrate ?? 200_000_000;
  const vc = videoCodecs(c);
  const ac = directAudioCodecs(c);
  const target = transcodeAudioTarget(c);
  const ranges = allowedRanges(c).join('|');
  const direct: DirectPlayProfile[] = c.containers.map((container) => (c.tvEngine && container === 'mkv' ? { Container: container, Type: 'Video' as const, VideoCodec: tvFile(c).video.join(','), AudioCodec: tvFile(c).audio.join(',') } : { Container: container, Type: 'Video' as const, VideoCodec: container === 'webm' ? join(['vp8', c.video.vp9 && 'vp9', c.video.av1 && 'av1']) : vc, AudioCodec: container === 'webm' ? 'vorbis,opus' : ac }));
  // Transcode/remux target: HLS. fMP4 segments (Apple, Chrome via hls.js) or TS (Tizen AVPlay). The audio list comes
  // first-choice-first, so TrueHD/DTS → E-AC-3 5.1 on Tizen/Apple and → AAC on Chrome, with the video stream copied.
  // (AV1 and VP9 go last: copied when the file has them, never what a conversion is made in. MPEG-TS can't carry either.)
  const fmp4 = c.cls !== 'tizen';
  const hlsVideo = join([c.video.hevc && 'hevc', 'h264', fmp4 && c.video.av1 && 'av1', fmp4 && c.video.vp9 && 'vp9']);
  // a browser's media source takes Opus and FLAC in fMP4 as they are: no conversion of a FLAC (lossless) or Opus track
  const mse = c.cls === 'chromium' || (c.cls === 'generic' && !c.hdr.baseLayer);
  const hlsAudio = target.codec === 'eac3' ? join(['eac3', c.audio.ac3 && 'ac3', 'aac']) : target.codec === 'ac3' ? join(['ac3', 'aac']) : join(['aac', mse && c.audio.opus && 'opus', mse && c.audio.flac && 'flac']);
  // the most channels copied, not only made: Dolby Digital Plus 7.1 goes through whole (Jellyfin's own Dolby encoders stop at 5.1)
  const carryChannels = target.codec === 'eac3' ? Math.max(target.channels, c.audio.maxChannels) : target.channels;
  const transcoding: TranscodingProfile[] = [
    {
      Container: c.cls === 'tizen' ? 'ts' : 'mp4', Type: 'Video', VideoCodec: hlsVideo, AudioCodec: hlsAudio, Protocol: 'hls', Context: 'Streaming',
      // as jellyfin-web: segments may break on non-keyframes only for Apple and for hls.js (no native HLS); Tizen's
      // native player needs keyframe-aligned segments when the video is copied
      MaxAudioChannels: String(carryChannels), MinSegments: c.cls === 'apple' ? 2 : 1, SegmentLength: 3, BreakOnNonKeyFrames: c.cls === 'apple' || !c.nativeHls, CopyTimestamps: false, EnableSubtitlesInManifest: false,
    },
  ];
  // iPad/Mac Safari's own HLS player: H.264 goes out as classic MPEG-TS HLS (what Safari has always played); fMP4 stays for HEVC
  // only. With fMP4 first, native Safari fetched the first segment of H.264 + E-AC-3 remuxes and then never started ("Reconnecting…").
  // iPhone plays through hls.js (Managed Media Source, nativeHls false): the same H.264 in fMP4, as Chrome gets it (hls.js turned
  // the TS into fMP4 for the media source anyway). That lets the server attach every language as its own rendition, so a language
  // switch changes only the sound in place instead of reloading the whole stream (11 Dec 2026).
  if (c.cls === 'apple') transcoding.unshift({ ...transcoding[0]!, Container: c.nativeHls ? 'ts' : 'mp4', VideoCodec: 'h264' });
  const combs = !c.hdr.baseLayer && c.cls !== 'tizen' && !c.tvEngine;
  const videoCond = (codec: string, extra: ProfileCondition[] = []): CodecProfile => ({
    Type: 'Video', Codec: codec,
    Conditions: [
      { Condition: 'LessThanEqual', Property: 'Width', Value: String(decodeWidth(c.video.maxWidth)), IsRequired: false },
      // 8K (7680×4320) only when the device decodes it; a 4K panel never gets an 8K direct play
      { Condition: 'LessThanEqual', Property: 'Height', Value: String(decodeHeight(c.video.maxWidth)), IsRequired: false },
      { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: ranges, IsRequired: false },
      // a browser shows interlaced video as it is stored, with comb lines: the server de-interlaces it (as Jellyfin's own web client asks)
      ...(combs ? [{ Condition: 'NotEquals' as const, Property: 'IsInterlaced' as const, Value: 'true', IsRequired: false }] : []),
      ...extra,
    ],
  });
  // the TV app plays a file whose level flag is above what the decoder lists (nativeDirectOk: most such flags are only set too high), so a
  // remux of the same file (its sound converted) must not re-encode the picture for that flag either
  const level = (own: number, floor: number) => (c.hdr.baseLayer && c.video.maxWidth >= WIDTH_4K ? Math.max(own, floor) : own);
  const codecProfiles: CodecProfile[] = [
    videoCond('h264', [
      { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'high|main|baseline|constrained baseline', IsRequired: false },
      { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: String(level(c.video.h264Level, 52)), IsRequired: false },
      { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
    ]),
  ];
  if (c.video.hevc)
    codecProfiles.push(videoCond('hevc', [
      { Condition: 'EqualsAny', Property: 'VideoProfile', Value: c.video.hevcMain10 ? 'main|main 10' : 'main', IsRequired: false },
      { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: String(level(c.video.hevcLevel, 183)), IsRequired: false },
      { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: c.video.hevcMain10 ? '10' : '8', IsRequired: false },
    ]));
  if (c.video.av1) codecProfiles.push(videoCond('av1', [{ Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'main', IsRequired: false }]));
  if (c.video.vp9) codecProfiles.push(videoCond('vp9', [{ Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'profile 0|profile 2', IsRequired: false }]));
  // (the TV app plays an AAC 5.1 file as it is on any output)
  const aacChannels = target.codec === 'aac' && !c.hdr.baseLayer ? target.channels : 6;
  codecProfiles.push({ Type: 'VideoAudio', Codec: 'aac', Conditions: [{ Condition: 'LessThanEqual', Property: 'AudioChannels', Value: String(aacChannels), IsRequired: false }, ...(c.cls === 'apple' ? [{ Condition: 'EqualsAny' as const, Property: 'AudioProfile' as const, Value: 'LC', IsRequired: false }] : [])] });
  if (c.audio.eac3 && !c.handheld) codecProfiles.push({ Type: 'VideoAudio', Codec: 'eac3', Conditions: [{ Condition: 'LessThanEqual', Property: 'AudioChannels', Value: String(c.audio.maxChannels), IsRequired: false }] });
  // (DTS Express has no DTS core: silence on every decoder and receiver, see classifyAudio)
  if (c.audio.dts) codecProfiles.push({ Type: 'VideoAudio', Codec: 'dts,dca', Conditions: [{ Condition: 'NotEquals', Property: 'AudioProfile', Value: 'DTS Express', IsRequired: false }] });
  // lossless sound with more speakers than this output has: the server folds it (audio.ts deviceHandles says the same)
  const lossless = join([c.audio.flac && 'flac', c.audio.lpcm && 'pcm_s16le', c.audio.lpcm && 'pcm_s24le']);
  if (lossless && c.audio.maxChannels < 8) codecProfiles.push({ Type: 'VideoAudio', Codec: lossless, Conditions: [{ Condition: 'LessThanEqual', Property: 'AudioChannels', Value: String(Math.max(2, c.audio.maxChannels)), IsRequired: false }] });
  // Subtitles are rendered in the player: text → WebVTT, ASS/SSA → libass (wasm), PGS → canvas (shared/subs/pgs.ts).
  // Nothing is burned in unless the person explicitly asks (then every format is Encode for this one play).
  const subs: SubtitleProfile[] = opts.burnInSubtitles
    ? ['vtt', 'srt', 'subrip', 'ass', 'ssa', 'pgssub', 'dvdsub', 'dvbsub'].map((Format) => ({ Format, Method: 'Encode' as const }))
    : [
        { Format: 'vtt', Method: 'External' },
        { Format: 'ass', Method: 'External' },
        { Format: 'ssa', Method: 'External' },
        { Format: 'pgssub', Method: 'External' },
      ];
  return {
    Name: opts.name ?? `evsiu Media (${c.cls})`,
    MaxStreamingBitrate: cap,
    MaxStaticBitrate: cap,
    MusicStreamingTranscodingBitrate: 384_000,
    DirectPlayProfiles: direct,
    TranscodingProfiles: transcoding,
    CodecProfiles: codecProfiles,
    SubtitleProfiles: subs,
  };
}

/**
 * The sound of a live channel that goes through Jellyfin (an antenna, a channel whose only stream is HEVC on a browser): a broadcast's
 * Dolby Digital 5.1 is copied where the device plays it, and a conversion (AAC, the first in the list) keeps as many channels as the
 * device's film sound does. Until 22 Dec 2026 every such channel was stereo.
 */
export function liveAudio(c: MediaCaps): { AudioCodec: string; MaxAudioChannels: string } {
  const dolby = liveDolby(c);
  return { AudioCodec: join(['aac', dolby.ac3 && 'ac3', dolby.eac3 && 'eac3']), MaxAudioChannels: String(transcodeAudioTarget(c).channels) };
}

/**
 * The Dolby sound a live channel may carry to this device. Channels come as MPEG-TS, and the web player's engine (hls.js: every browser,
 * Samsung, LG) reads Dolby Digital there but not Dolby Digital Plus; Safari's own player and the TV app read both.
 */
export function liveDolby(c: MediaCaps): { ac3: boolean; eac3: boolean } {
  const own = !!c.hdr.baseLayer || (c.cls === 'apple' && c.nativeHls);
  return { ac3: c.audio.ac3 && !c.handheld, eac3: c.audio.eac3 && !c.handheld && own };
}

/** what nativeDirectOk needs to know about a file (Jellyfin's MediaSourceInfo + the chosen audio track) */
export interface DirectSource {
  container?: string | null;
  video?: { codec?: string | null; profile?: string | null; width?: number | null; bitDepth?: number | null; range?: string | null } | null;
  audio?: AudioTrackInfo | null;
}

/**
 * Can the TV app's own player (Media3, `hdr.baseLayer`) play this file as it is, whatever Jellyfin's stream builder says? A remux
 * carries only AAC / AC-3 / E-AC-3, so a refusal turns TrueHD Atmos or DTS-HD MA into Dolby Digital Plus 5.1 (Spider-Man and The
 * Odyssey on the Zidoo, 21 Dec 2026). Only facts the app measured on the device count here.
 */
export function nativeDirectOk(c: MediaCaps, src: DirectSource): boolean {
  if (!c.hdr.baseLayer || !src.video || !src.audio) return false;
  const boxes = (src.container ?? '').toLowerCase().split(',').map((x) => (x === 'matroska' ? 'mkv' : x === 'mpegts' ? 'ts' : x));
  if (!boxes.some((b) => c.containers.includes(b))) return false;
  const codec = (src.video.codec ?? '').toLowerCase();
  const deep = (src.video.bitDepth ?? 8) > 8;
  const decodes = codec === 'h264' ? c.video.h264 && !deep : codec === 'hevc' ? (deep ? c.video.hevcMain10 : c.video.hevc) : codec === 'av1' ? c.video.av1 : codec === 'vp9' ? c.video.vp9 : false;
  if (!decodes || (src.video.width ?? 0) > decodeWidth(c.video.maxWidth)) return false;
  // 4:2:2, 4:4:4, 12-bit and H.264 Extended video: no TV box decodes them, and Media3 then plays the sound over a black screen
  if (/4:[24]:[24]|rext|format range|high 4|^professional|^extended$|^profile [13]$/i.test(src.video.profile ?? '') || (src.video.bitDepth ?? 8) > 10) return false;
  if (codec === 'av1' && /^high/i.test(src.video.profile ?? '')) return false;
  if (src.video.range && !allowedRanges(c).includes(src.video.range)) return false;
  return !!deviceHandles(c, classifyAudio(src.audio), src.audio.channels);
}

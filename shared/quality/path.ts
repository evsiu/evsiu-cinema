// Playback decision (mirrors Jellyfin's StreamBuilder at the level that matters to people) and the human
// "quality path" line + "Why?" explainer shown in the player.
import type { MediaCaps } from './caps';
import { allowedRanges, transcodeAudioTarget } from './profile';

export interface SourceInfo {
  container: string;
  video: { codec: string; width: number; height?: number; range: string; bitDepth?: number };
  audio: { codec: string; channels: number; atmos?: boolean; title?: string };
  bitrateMbps?: number;
}

export type Decision = 'direct' | 'remux' | 'audio-transcode' | 'transcode';

/** Jellyfin TranscodeReason names (MediaBrowser.Model/Session/TranscodeReason.cs, 10.11). */
export const TRANSCODE_REASONS = [
  'ContainerNotSupported', 'VideoCodecNotSupported', 'AudioCodecNotSupported', 'SubtitleCodecNotSupported', 'AudioIsExternal', 'SecondaryAudioNotSupported',
  'StreamCountExceedsLimit', 'VideoProfileNotSupported', 'VideoRangeTypeNotSupported', 'VideoCodecTagNotSupported', 'VideoLevelNotSupported',
  'VideoResolutionNotSupported', 'VideoBitDepthNotSupported', 'VideoFramerateNotSupported', 'RefFramesNotSupported', 'AnamorphicVideoNotSupported',
  'InterlacedVideoNotSupported', 'AudioChannelsNotSupported', 'AudioProfileNotSupported', 'AudioSampleRateNotSupported', 'AudioBitDepthNotSupported',
  'ContainerBitrateExceedsLimit', 'VideoBitrateNotSupported', 'AudioBitrateNotSupported', 'UnknownVideoStreamInfo', 'UnknownAudioStreamInfo', 'DirectPlayError',
] as const;
export type Reason = (typeof TRANSCODE_REASONS)[number];

export interface PlaybackPlan {
  decision: Decision;
  reasons: Reason[];
  audioOut: { codec: string; channels: number; passthrough: boolean };
  videoOut: { codec: string; width: number; range: string };
}

/** Reasons that force the video stream to be re-encoded (burned-in subtitles need a video encode too). */
const VIDEO_REASONS: Reason[] = [
  'VideoCodecNotSupported', 'VideoProfileNotSupported', 'VideoRangeTypeNotSupported', 'VideoCodecTagNotSupported', 'VideoLevelNotSupported', 'VideoResolutionNotSupported',
  'VideoBitDepthNotSupported', 'VideoFramerateNotSupported', 'RefFramesNotSupported', 'AnamorphicVideoNotSupported', 'InterlacedVideoNotSupported', 'VideoBitrateNotSupported',
  'ContainerBitrateExceedsLimit', 'SubtitleCodecNotSupported', 'UnknownVideoStreamInfo',
];
/** Reasons that only touch audio (video can be copied). */
const AUDIO_REASONS: Reason[] = [
  'AudioCodecNotSupported', 'AudioChannelsNotSupported', 'AudioProfileNotSupported', 'AudioSampleRateNotSupported', 'AudioBitDepthNotSupported', 'AudioBitrateNotSupported',
  'AudioIsExternal', 'SecondaryAudioNotSupported', 'UnknownAudioStreamInfo',
];

const norm = (c: string) => {
  const x = c.toLowerCase();
  if (x === 'dca' || x.startsWith('dts')) return 'dts';
  if (x === 'h265') return 'hevc';
  if (x === 'avc') return 'h264';
  if (x.startsWith('pcm')) return 'lpcm';
  if (x === 'ac-4') return 'ac4';
  return x;
};

/**
 * The range a stream falls back to when its dynamic layer is dropped. Jellyfin's EncodingHelper copies the video and
 * strips the Dolby Vision / HDR10+ metadata when the client supports the base (DOVIWithHDR10 → HDR10 etc.), so a
 * VideoRangeTypeNotSupported reason does not always mean re-encoding.
 */
export function baseLayerRange(range: string): string | null {
  if (range === 'DOVIWithHDR10' || range === 'DOVIWithHDR10Plus' || range === 'HDR10Plus' || range === 'DOVIWithEL' || range === 'DOVIWithELHDR10Plus') return 'HDR10';
  if (range === 'DOVIWithHLG') return 'HLG';
  if (range === 'DOVIWithSDR') return 'SDR';
  return null;
}

/** True when the video can be copied with its dynamic HDR layer removed (no re-encode). */
function rangeCopyable(range: string, caps: MediaCaps): boolean {
  const allowed = allowedRanges(caps);
  if (allowed.includes(range)) return true;
  const base = baseLayerRange(range);
  return !!base && allowed.includes(base) && !(base === 'SDR' && allowed.length === 1 && range !== 'SDR');
}

export function planPlayback(src: SourceInfo, caps: MediaCaps, maxBitrateMbps = Infinity): PlaybackPlan {
  const reasons: Reason[] = [];
  const v = norm(src.video.codec);
  const a = norm(src.audio.codec);
  const vOk = (v === 'h264' && caps.video.h264) || (v === 'hevc' && caps.video.hevc) || (v === 'av1' && caps.video.av1) || (v === 'vp9' && caps.video.vp9);
  if (!vOk) reasons.push('VideoCodecNotSupported');
  if (src.video.width > caps.video.maxWidth) reasons.push('VideoResolutionNotSupported');
  if ((src.video.bitDepth ?? 8) > 8 && v === 'hevc' && !caps.video.hevcMain10) reasons.push('VideoBitDepthNotSupported');
  if (!allowedRanges(caps).includes(src.video.range)) reasons.push('VideoRangeTypeNotSupported');
  if (src.bitrateMbps && src.bitrateMbps > maxBitrateMbps) reasons.push('ContainerBitrateExceedsLimit');
  const audioSupported = { aac: caps.audio.aac, mp3: true, ac3: caps.audio.ac3, eac3: caps.audio.eac3, ac4: !!caps.audio.ac4, lpcm: !!caps.audio.lpcm, opus: caps.audio.opus, flac: caps.audio.flac, truehd: caps.audio.truehd, dts: caps.audio.dts } as Record<string, boolean>;
  if (!audioSupported[a]) reasons.push('AudioCodecNotSupported');
  else if (src.audio.channels > caps.audio.maxChannels && !caps.passthrough) reasons.push('AudioChannelsNotSupported');
  if (!caps.containers.includes(src.container.toLowerCase())) reasons.push('ContainerNotSupported');

  // a range Jellyfin can copy with the DV/HDR10+ layer stripped is a remux, not a video re-encode
  const stripOnly = reasons.includes('VideoRangeTypeNotSupported') && rangeCopyable(src.video.range, caps);
  const videoBad = reasons.some((r) => VIDEO_REASONS.includes(r) && !(stripOnly && r === 'VideoRangeTypeNotSupported'));
  const audioBad = reasons.some((r) => AUDIO_REASONS.includes(r));
  const target = transcodeAudioTarget(caps);
  const decision: Decision = videoBad ? 'transcode' : audioBad ? 'audio-transcode' : reasons.includes('ContainerNotSupported') || stripOnly ? 'remux' : 'direct';
  const audioOut = audioBad || (decision === 'transcode' && !audioSupported[a])
    ? { codec: target.codec, channels: Math.min(target.channels, src.audio.channels), passthrough: caps.passthrough && target.codec !== 'aac' }
    : { codec: a, channels: src.audio.channels, passthrough: caps.passthrough && ['eac3', 'ac3', 'truehd', 'dts'].includes(a) };
  const videoOut = videoBad
    ? { codec: 'h264', width: Math.min(1920, src.video.width), range: 'SDR' }
    : { codec: v, width: src.video.width, range: stripOnly ? baseLayerRange(src.video.range)! : src.video.range };
  return { decision, reasons, audioOut, videoOut };
}

/** Parse Jellyfin's TranscodingUrl/MediaSource into a decision (live mode). Unknown reason names are kept out. */
export function planFromJellyfin(ms: { SupportsDirectPlay?: boolean | null; SupportsDirectStream?: boolean | null; TranscodingUrl?: string | null }, src?: SourceInfo, caps?: MediaCaps): { decision: Decision; reasons: Reason[] } {
  if (ms.SupportsDirectPlay) return { decision: 'direct', reasons: [] };
  const q = ms.TranscodingUrl ? new URLSearchParams(ms.TranscodingUrl.split('?')[1] ?? '') : null;
  const reasons = (q?.get('TranscodeReasons') ?? '').split(',').filter((r): r is Reason => (TRANSCODE_REASONS as readonly string[]).includes(r));
  if (!ms.TranscodingUrl) return { decision: 'remux', reasons };
  const stripOnly = !!src && !!caps && reasons.includes('VideoRangeTypeNotSupported') && rangeCopyable(src.video.range, caps);
  if (reasons.some((r) => VIDEO_REASONS.includes(r) && !(stripOnly && r === 'VideoRangeTypeNotSupported'))) return { decision: 'transcode', reasons };
  if (reasons.some((r) => AUDIO_REASONS.includes(r))) return { decision: 'audio-transcode', reasons };
  return { decision: 'remux', reasons };
}

/** One plain sentence per reason, for the "Why?" panel. */
export const REASON_TEXT: Record<Reason, string> = {
  ContainerNotSupported: 'This device can’t open the file’s container, so it is repackaged (nothing re-encoded).',
  VideoCodecNotSupported: 'This device can’t decode the video codec.',
  AudioCodecNotSupported: 'This device can’t play the audio codec.',
  SubtitleCodecNotSupported: 'The chosen subtitles are burned into the picture, which means re-encoding the whole video. Pick “Off” or a text track to avoid it.',
  AudioIsExternal: 'The audio track is a separate file, so it is muxed in on the fly.',
  SecondaryAudioNotSupported: 'This device can only play the first audio track directly.',
  StreamCountExceedsLimit: 'The file has more streams than this device accepts.',
  VideoProfileNotSupported: 'The video uses a codec profile this device can’t decode (e.g. HEVC Main 10 on a Main-only decoder).',
  VideoRangeTypeNotSupported: 'This display path can’t show the video’s HDR format, so it is tone-mapped.',
  VideoCodecTagNotSupported: 'The video is tagged in a way this player rejects (e.g. hev1 instead of hvc1).',
  VideoLevelNotSupported: 'The video’s codec level is above what this decoder supports.',
  VideoResolutionNotSupported: 'The video is larger than this device can decode, so it is scaled down.',
  VideoBitDepthNotSupported: 'The video’s bit depth (10-bit) isn’t supported by this decoder.',
  VideoFramerateNotSupported: 'The frame rate is above what this device can decode.',
  RefFramesNotSupported: 'The video uses more reference frames than this decoder allows.',
  AnamorphicVideoNotSupported: 'Anamorphic video has to be resized for this device.',
  InterlacedVideoNotSupported: 'Interlaced video has to be deinterlaced for this device.',
  AudioChannelsNotSupported: 'The audio has more channels than this device takes.',
  AudioProfileNotSupported: 'The audio uses a profile this device can’t decode.',
  AudioSampleRateNotSupported: 'The audio sample rate isn’t supported here.',
  AudioBitDepthNotSupported: 'The audio bit depth isn’t supported here.',
  ContainerBitrateExceedsLimit: 'You chose a lower bitrate for this play, so a smaller version is made on the fly.',
  VideoBitrateNotSupported: 'The video bitrate is above this device’s limit.',
  AudioBitrateNotSupported: 'The audio bitrate is above this device’s limit.',
  UnknownVideoStreamInfo: 'Jellyfin couldn’t read the video stream details, so it re-encodes to be safe.',
  UnknownAudioStreamInfo: 'Jellyfin couldn’t read the audio stream details.',
  DirectPlayError: 'Direct play failed earlier, so Jellyfin falls back to streaming.',
};

export const resLabel = (w: number) => (w >= 7600 ? '4320p (8K)' : w >= 3800 ? '2160p' : w >= 1900 ? '1080p' : w >= 1270 ? '720p' : 'SD');
export const codecLabel = (c: string) => ({ hevc: 'HEVC', h264: 'H.264', av1: 'AV1', vp9: 'VP9' })[norm(c)] ?? c.toUpperCase();
export function rangeLabel(r: string): string {
  if (r === 'HDR10Plus') return 'HDR10+';
  if (r === 'HDR10' || r === 'HLG') return r;
  if (r === 'DOVI') return 'Dolby Vision';
  if (r.startsWith('DOVIWith')) return `Dolby Vision (${r.replace('DOVIWith', '').replace('Plus', '+').replace('EL', '')} base)`;
  return '';
}
export function audioLabel(codec: string, channels: number, atmos?: boolean): string {
  const c = norm(codec);
  const name = ({ eac3: 'E-AC-3', ac3: 'AC-3', ac4: 'AC-4', truehd: 'TrueHD', dts: 'DTS-HD MA', aac: 'AAC', opus: 'Opus', flac: 'FLAC', lpcm: 'LPCM', mp3: 'MP3' } as Record<string, string>)[c] ?? c.toUpperCase();
  if (atmos && (c === 'eac3' || c === 'truehd')) return `${name} Atmos`;
  const ch = channels >= 8 ? '7.1' : channels >= 6 ? '5.1' : channels === 2 ? 'stereo' : `${channels}ch`;
  return `${name} ${ch}`;
}

export interface QualityPath {
  decision: Decision;
  line: string;
  why: string[];
  /** the UI offers "Request 4K version" (an 8K file on a 4K device: never transcoded without saying so) */
  offer?: 'request-4k';
  /** a short warning shown on the quality-path line itself */
  warning?: string;
}

/** An 8K source on a device that can't decode 8K. */
const is8kOn4k = (srcWidth: number, caps: MediaCaps) => srcWidth >= 7600 && caps.video.maxWidth < 7600;

export function describeQualityPath(src: SourceInfo, plan: PlaybackPlan, caps: MediaCaps): QualityPath {
  const v = `${resLabel(src.video.width)} ${codecLabel(src.video.codec)}${rangeLabel(src.video.range) ? ` ${rangeLabel(src.video.range)}` : ''}`;
  const aIn = audioLabel(src.audio.codec, src.audio.channels, src.audio.atmos);
  const aOutAtmos = plan.audioOut.codec === norm(src.audio.codec) ? src.audio.atmos : false;
  const aOut = audioLabel(plan.audioOut.codec, plan.audioOut.channels, aOutAtmos);
  const pass = plan.audioOut.passthrough ? ' passthrough' : '';
  const why: string[] = [];
  let line: string;
  switch (plan.decision) {
    case 'direct':
      line = `Direct play · ${v} · ${aOut}${pass}`;
      why.push('The file is sent to this device exactly as it is on the NAS: no re-encoding, best possible picture and sound.');
      if (plan.audioOut.passthrough) why.push(`${aOut} is bitstreamed to your TV/soundbar, which decodes it${aOutAtmos ? ' with Atmos height channels' : ''}.`);
      if (src.video.range.startsWith('DOVIWith') && !caps.hdr.dv) why.push(`This device has no Dolby Vision, so it shows the ${rangeLabel(src.video.range).replace(/.*\((.*) base\)/, '$1')} base layer — same mastering, no dynamic DV metadata.`);
      break;
    case 'remux':
      if (plan.videoOut.range !== src.video.range) {
        line = `Direct stream · ${resLabel(src.video.width)} ${codecLabel(src.video.codec)} ${rangeLabel(plan.videoOut.range) || plan.videoOut.range} (from ${rangeLabel(src.video.range)}) · ${aOut}${pass}`;
        why.push(`This device has no ${src.video.range.startsWith('DOVI') ? 'Dolby Vision' : 'HDR10+'} decoder, so Jellyfin copies the video and drops that layer, keeping the ${rangeLabel(plan.videoOut.range) || plan.videoOut.range} picture underneath. Nothing is re-encoded.`);
      } else {
        line = `Direct stream · ${v} · ${aOut}${pass} · container repackaged`;
        why.push(`This device can't open ${src.container.toUpperCase()} files directly, so Jellyfin repackages the same video and audio into HLS. Nothing is re-encoded.`);
      }
      break;
    case 'audio-transcode':
      line = `Audio converted (${aIn} → ${aOut}) · ${plan.videoOut.range !== src.video.range ? `video copied (${src.video.range.startsWith('DOVI') ? 'Dolby Vision' : 'HDR10+'} layer dropped)` : 'video untouched'}`;
      why.push(`The ${v} video is copied bit-for-bit; only the audio is converted, which is cheap for the NAS.`);
      if (norm(src.audio.codec) === 'truehd' || norm(src.audio.codec) === 'dts') {
        why.push(caps.cls === 'tizen'
          ? `Samsung TVs can't play ${norm(src.audio.codec) === 'dts' ? 'DTS of any kind' : 'TrueHD from apps'}, so Jellyfin converts it to ${aOut}.`
          : `This browser can't decode or bitstream ${aIn.replace(/ (Atmos|7\.1|5\.1)$/, '')}, so Jellyfin converts it to ${aOut}.`);
        if (src.audio.atmos) why.push('Jellyfin cannot encode Atmos, so the converted track is plain surround. For lossless Atmos, play the Best-quality version on a player that bitstreams TrueHD (e.g. NVIDIA Shield).');
      } else why.push(`This device can't play ${aIn}.`);
      for (const r of plan.reasons) if (r !== 'AudioCodecNotSupported') why.push(REASON_TEXT[r]);
      break;
    default:
      line = `Transcoding · ${resLabel(plan.videoOut.width)} ${codecLabel(plan.videoOut.codec)}${rangeLabel(plan.videoOut.range) ? ` ${rangeLabel(plan.videoOut.range)}` : ''} · ${aOut}${plan.reasons.includes('SubtitleCodecNotSupported') ? ' · subtitles burned in' : ''}`;
      if (plan.reasons.includes('VideoRangeTypeNotSupported') && src.video.range === 'DOVI')
        why.push('This is Dolby Vision without an HDR10 fallback (profile 5). Devices without Dolby Vision would show wrong (green/purple) colours, so Jellyfin tone-maps it to SDR on the NAS — heavy work. Prefer a release with HDR10.');
      else if (plan.reasons.includes('VideoRangeTypeNotSupported')) why.push(`This display path can't show ${rangeLabel(src.video.range) || src.video.range}, so the NAS tone-maps it to SDR.`);
      if (plan.reasons.includes('VideoCodecNotSupported')) why.push(`This device can't decode ${codecLabel(src.video.codec)}${caps.cls === 'chromium' ? ' (Chrome/Edge need hardware HEVC support)' : ''}, so the NAS re-encodes the video to H.264.`);
      if (plan.reasons.includes('VideoResolutionNotSupported')) why.push('The video is larger than this screen can decode, so it is scaled down.');
      for (const r of plan.reasons) if (!['VideoRangeTypeNotSupported', 'VideoCodecNotSupported', 'VideoResolutionNotSupported'].includes(r)) why.push(REASON_TEXT[r]);
      why.push('Re-encoding video costs NAS CPU/GPU time and some picture quality; direct play is always tried first.');
  }
  let offer: QualityPath['offer'];
  let warning: string | undefined;
  if (is8kOn4k(src.video.width, caps)) {
    offer = 'request-4k';
    const screen = caps.video.maxWidth >= 3800 ? '4K' : 'HD';
    warning = `8K file on a ${screen} screen — the NAS is scaling it down`;
    why.unshift(`This is an 8K file and this screen decodes at most ${screen}, so the NAS has to scale 8K down in real time. That is heavy work for the NAS (heavier still with HDR tone mapping) and shows nothing more on a ${screen} panel. Play the 4K version to play it directly.`);
  }
  if (caps.networkCapMbps && (src.bitrateMbps ?? 0) * 1.6 > caps.networkCapMbps * 0.8) why.push(`This TV's Ethernet port tops out around ${caps.networkCapMbps} Mbps; this file's peaks can exceed it, so use Wi-Fi 6 or an external player with gigabit for remuxes.`);
  return { decision: plan.decision, line: warning ? `${line} · ⚠ ${warning}` : line, why, ...(offer ? { offer, warning } : {}) };
}

/**
 * "Play the 4K version instead" for an 8K file on a smaller screen (audit fix: it always navigated to lane=now, which
 * replays the same 8K file when that IS the Play-now version). Only a Best-quality (8K) play has a different
 * version to switch to — the Play-now lane, which plays or requests the regular 4K copy. On the Play-now lane the
 * server already picked the largest version this screen decodes, so there is no other version to offer.
 */
export function fourKOffer(s: { titleId: string; lane?: 'now' | 'best'; qualityPath?: { offer?: string } }): { path: string } | null {
  if (s.qualityPath?.offer !== 'request-4k' || s.lane !== 'best') return null;
  return { path: `/play/${encodeURIComponent(s.titleId)}?lane=now` };
}

/** transcode reasons that say nothing about the video stream itself (the video can still be copied) */
const NON_VIDEO_REASONS = new Set([
  'ContainerNotSupported', 'AudioCodecNotSupported', 'AudioChannelsNotSupported', 'AudioProfileNotSupported', 'AudioSampleRateNotSupported',
  'AudioBitDepthNotSupported', 'AudioBitrateNotSupported', 'SecondaryAudioNotSupported', 'SubtitleCodecNotSupported', 'UnknownAudioStreamInfo', 'DirectPlayError',
]);

/**
 * Jellyfin's StreamBuilder writes AllowVideoStreamCopy=false into the TranscodingUrl when the only video problem is the
 * HDR range (Dolby Vision 8.1 on an HDR10-only TV). Its encoder would copy that video (the HDR10 base layer plays as is),
 * but the flag forbids it, so every seek restarted ffmpeg as a full 4K HDR → SDR tone-map (Spider-Man, 9 Dec 2026: 5 fps
 * from a Usenet file, the play never started). When every other reason is about audio / container / subtitles and the
 * range has a base layer this client shows, the flag is turned back on: a remux, same picture quality, a fraction of the work.
 */
export function allowBaseLayerCopy(transcodingUrl: string, range: string | undefined, caps: MediaCaps): string {
  const m = /([?&])AllowVideoStreamCopy=false(?=&|$)/i.exec(transcodingUrl);
  if (!m || !range) return transcodingUrl;
  const reasons = (/[?&]TranscodeReasons=([^&]*)/i.exec(transcodingUrl)?.[1] ?? '').split(/,|%2C/i).map((x) => decodeURIComponent(x).trim()).filter(Boolean);
  if (!reasons.includes('VideoRangeTypeNotSupported')) return transcodingUrl;
  if (!reasons.every((r) => r === 'VideoRangeTypeNotSupported' || NON_VIDEO_REASONS.has(r))) return transcodingUrl;
  const base = baseLayerRange(range);
  if (!base || base === 'SDR' || !rangeCopyable(range, caps)) return transcodingUrl;
  return transcodingUrl.replace(m[0], `${m[1]}AllowVideoStreamCopy=true`);
}

import { describe, expect, it } from 'vitest';
import { audioEffectsAvailable, capsFromProbe, classifyClient, multiviewMax, multiviewStart, type ClientClass, type ProbeResults } from '../../shared/quality/caps';
import { describeQualityPath, planFromJellyfin, planPlayback, REASON_TEXT, TRANSCODE_REASONS, type SourceInfo } from '../../shared/quality/path';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Jellyfin + jellyfin-web sources the reviewer cloned (ground truth); tests that need them skip when absent. */
const EXT = process.env.JELLYFIN_SRC ?? '/tmp/claude-0/-home-claude/d0b6c76f-e45b-5bdc-9017-fa9c285a741e/scratchpad/ext';
import { allowedRanges, buildDeviceProfile, liveAudio, liveDolby } from '../../shared/quality/profile';
import { PROBES } from '../fixtures/probes';

const caps = (c: ClientClass, extra: ProbeResults = {}) => capsFromProbe(c, { ...PROBES[c], ...extra });

const remux: SourceInfo = { container: 'mkv', video: { codec: 'hevc', width: 3840, range: 'DOVIWithHDR10', bitDepth: 10 }, audio: { codec: 'truehd', channels: 8, atmos: true }, bitrateMbps: 58 };
const webdl: SourceInfo = { container: 'mkv', video: { codec: 'hevc', width: 3840, range: 'HDR10Plus', bitDepth: 10 }, audio: { codec: 'eac3', channels: 6, atmos: true }, bitrateMbps: 18 };
const dvP5: SourceInfo = { container: 'mp4', video: { codec: 'hevc', width: 3840, range: 'DOVI', bitDepth: 10 }, audio: { codec: 'eac3', channels: 6, atmos: true }, bitrateMbps: 16 };
const dts: SourceInfo = { container: 'mkv', video: { codec: 'h264', width: 1920, range: 'SDR' }, audio: { codec: 'dts', channels: 6 }, bitrateMbps: 12 };

describe('client classification', () => {
  it('recognises Tizen, Safari, Chromium and others', () => {
    expect(classifyClient('Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36')).toBe('tizen');
    expect(classifyClient('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15')).toBe('apple');
    expect(classifyClient('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('apple');
    expect(classifyClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 Edg/141.0')).toBe('chromium');
    expect(classifyClient('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36')).toBe('chromium');
    expect(classifyClient('Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0')).toBe('generic');
  });
  it('Multiview tile limits: 2 on Samsung and LG, 4 elsewhere', () => {
    expect(multiviewMax({ cls: 'tizen' })).toBe(2);
    expect(multiviewMax({ cls: 'chromium' })).toBe(4);
    // an LG plays one video at a time: two tiles, one of them moving
    expect(multiviewMax({ cls: 'chromium', tvEngine: true })).toBe(2);
    expect(multiviewStart({ cls: 'chromium', tvEngine: true })).toBe(1);
  });
});

describe('DeviceProfile per client class', () => {
  for (const cls of ['tizen', 'apple', 'chromium', 'generic'] as ClientClass[]) {
    it(`${cls}: snapshot`, () => expect(buildDeviceProfile(caps(cls))).toMatchSnapshot());
  }
  it('Tizen S95: HEVC Main10 4K, HDR10/HDR10+, DV only with fallback, E-AC-3/AC-3 passthrough, no TrueHD/DTS, link cap never a Jellyfin limit', () => {
    const c = caps('tizen');
    const p = buildDeviceProfile(c);
    expect(c.hdr.dv).toBe(false);
    // as jellyfin-web's browserDeviceProfile.js for Tizen ≥ 3: base layers of DV (incl. profile 7 EL and "DOVIInvalid") play
    expect(allowedRanges(c)).toEqual(['SDR', 'DOVIWithSDR', 'HDR10', 'HDR10Plus', 'DOVIWithHDR10', 'DOVIWithHDR10Plus', 'DOVIWithEL', 'DOVIWithELHDR10Plus', 'DOVIInvalid', 'HLG', 'DOVIWithHLG']);
    expect(allowedRanges(c)).not.toContain('DOVI'); // profile 5 rejected → would be green/purple
    expect(p.DirectPlayProfiles.map((d) => d.Container)).toEqual(['mkv', 'mp4', 'm4v', 'ts', 'mov']);
    // Samsung's 2025 list: AC-3, E-AC-3, AC-4, Opus, LPCM, AAC — never TrueHD, DTS or FLAC
    expect(p.DirectPlayProfiles[0].AudioCodec).toBe('aac,mp3,ac3,eac3,ac4,opus,pcm_s16le,pcm_s24le');
    expect(p.DirectPlayProfiles[0].AudioCodec).not.toMatch(/truehd|dts|dca/);
    // native HLS on Tizen: keyframe-aligned segments (jellyfin-web: BreakOnNonKeyFrames only for Apple / hls.js)
    expect(p.TranscodingProfiles[0]).toMatchObject({ Container: 'ts', Protocol: 'hls', VideoCodec: 'hevc,h264', AudioCodec: 'eac3,ac3,aac', MaxAudioChannels: '8', SegmentLength: 3, BreakOnNonKeyFrames: false, MinSegments: 1 });
    const hevcConds = p.CodecProfiles.find((x) => x.Codec === 'hevc')!.Conditions;
    expect(hevcConds).toContainEqual({ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '10', IsRequired: false });
    expect(hevcConds).toContainEqual({ Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'main|main 10', IsRequired: false });
    expect(hevcConds).toContainEqual({ Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '183', IsRequired: false });
    expect(p.CodecProfiles.find((x) => x.Codec === 'h264')!.Conditions).toContainEqual({ Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '51', IsRequired: false });
    // the 100 Mbps port is only known on Ethernet and is a smart-start input, never MaxStreamingBitrate
    expect(c.networkCapMbps).toBeUndefined();
    expect(caps('tizen', { ethernet: true }).networkCapMbps).toBe(94);
    expect(p.MaxStreamingBitrate).toBe(200_000_000);
    expect(buildDeviceProfile(caps('tizen', { ethernet: true })).MaxStreamingBitrate).toBe(200_000_000);
    // subtitles: rendered by the player, never burned in by default
    expect(p.SubtitleProfiles).toEqual([{ Format: 'vtt', Method: 'External' }, { Format: 'ass', Method: 'External' }, { Format: 'ssa', Method: 'External' }, { Format: 'pgssub', Method: 'External' }]);
    expect(buildDeviceProfile(c, { burnInSubtitles: true }).SubtitleProfiles.every((x) => x.Method === 'Encode')).toBe(true);
  });
  it('Apple Safari: HEVC + DV (incl. profile 5), E-AC-3 Atmos, fMP4 HLS, no mkv', () => {
    const c = caps('apple');
    const p = buildDeviceProfile(c);
    expect(allowedRanges(c)).toContain('DOVI');
    expect(p.DirectPlayProfiles.map((d) => d.Container)).not.toContain('mkv');
    expect(p.TranscodingProfiles[1]).toMatchObject({ Container: 'mp4', AudioCodec: 'eac3,ac3,aac', VideoCodec: 'hevc,h264', BreakOnNonKeyFrames: true, MinSegments: 2 });
    // Safari decodes E-AC-3 itself (no bitstream to an AVR) → dialogue/loudness effects work
    expect(c.passthrough).toBe(false);
    expect(audioEffectsAvailable(c, 'eac3', 'direct')).toEqual({ ok: true });
  });
  it('Safari: H.264 HLS is MPEG-TS for its own player, fMP4 for hls.js on the iPhone (so languages switch in place)', () => {
    expect(buildDeviceProfile(caps('apple', { nativeHls: true })).TranscodingProfiles[0]).toMatchObject({ Container: 'ts', VideoCodec: 'h264' });
    const iphone = buildDeviceProfile(caps('apple', { nativeHls: false }));
    expect(iphone.TranscodingProfiles[0]).toMatchObject({ Container: 'mp4', VideoCodec: 'h264', BreakOnNonKeyFrames: true });
    expect(iphone.TranscodingProfiles[1]).toMatchObject({ Container: 'mp4', VideoCodec: 'hevc,h264' });
  });
  it('Chrome/Edge: AAC/Opus, E-AC-3 only when the browser says so, never DV/TrueHD/DTS', () => {
    const c = caps('chromium');
    const p = buildDeviceProfile(c);
    expect(p.DirectPlayProfiles[0].AudioCodec).toBe('aac,mp3,opus,flac');
    expect(p.TranscodingProfiles[0]).toMatchObject({ Container: 'mp4', AudioCodec: 'aac,opus,flac', MaxAudioChannels: '6', BreakOnNonKeyFrames: true });
    expect(allowedRanges(c)).toEqual(['SDR', 'HDR10', 'HDR10Plus', 'HLG']); // no DOVI* on HDR10-only browsers (Jellyfin strips the layer)
    expect(buildDeviceProfile(caps('chromium', { eac3: true, dolbyMc: true })).DirectPlayProfiles[0].AudioCodec).toContain('eac3');
    // an MSE / canPlayType guess (no MediaCapabilities proof) never turns Dolby on: desktop Chrome plays that as silence
    const guess = caps('chromium', { ac3: true, eac3: true, eac3Atmos: true, dts: true, truehd: true });
    expect(guess.audio).toMatchObject({ ac3: false, eac3: false, eac3Atmos: false, dts: false, truehd: false });
    expect(buildDeviceProfile(guess).DirectPlayProfiles[0].AudioCodec).not.toContain('eac3');
    const proven = caps('chromium', { ac3: true, eac3: true, dts: true, truehd: true, dolbyMc: true });
    expect(proven.audio).toMatchObject({ ac3: true, eac3: true, dts: false, truehd: false });
    // native-shell classes are untouched by the Chromium rule
    expect(caps('tizen').audio).toMatchObject({ ac3: true, eac3: true });
    expect(buildDeviceProfile(caps('chromium', { hevc: false })).DirectPlayProfiles[0].VideoCodec).toBe('h264,av1,vp9');
    expect(p.DirectPlayProfiles.find((d) => d.Container === 'webm')).toMatchObject({ VideoCodec: 'vp8,vp9,av1', AudioCodec: 'vorbis,opus' });
  });
  it('Android TV app (baseLayer): DV 8.x direct-plays on the HEVC base when the TV has no DV; profile 5/7 never', () => {
    // the Zidoo on a Samsung S95C: HDR10 + HDR10+ + HLG, no DV. Before: no DOVI* ranges → a remux that stripped DV and turned TrueHD into E-AC-3
    const c = caps('chromium');
    const zidoo = { ...c, cls: 'generic' as const, hdr: { hdr10: true, hdr10plus: true, hlg: true, dv: false, dvRequiresFallback: false, baseLayer: true } };
    expect(allowedRanges(zidoo)).toEqual(['SDR', 'DOVIWithSDR', 'HDR10', 'HDR10Plus', 'DOVIWithHDR10', 'DOVIWithHDR10Plus', 'HLG', 'DOVIWithHLG']);
    expect(allowedRanges(zidoo)).not.toContain('DOVI');
    expect(allowedRanges(zidoo)).not.toContain('DOVIWithEL');
    // an older app build (no baseLayer) is unchanged
    expect(allowedRanges({ ...zidoo, hdr: { ...zidoo.hdr, baseLayer: undefined } })).toEqual(['SDR', 'HDR10', 'HDR10Plus', 'HLG']);
  });
  it('generic: H.264/AAC only, SDR only', () => {
    const c = caps('generic');
    expect(buildDeviceProfile(c).DirectPlayProfiles[0]).toMatchObject({ VideoCodec: 'h264', AudioCodec: 'aac,mp3' });
    expect(allowedRanges(c)).toEqual(['SDR']);
  });
  it('HEVC Main (8-bit) only decoder: profile main, 8-bit, no 10-bit direct play', () => {
    const c = capsFromProbe('chromium', { h264: true, hevcMain8: true, aac: true });
    const hevc = buildDeviceProfile(c).CodecProfiles.find((x) => x.Codec === 'hevc')!.Conditions;
    expect(c.video.hevcMain10).toBe(false);
    expect(hevc).toContainEqual({ Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'main', IsRequired: false });
    expect(hevc).toContainEqual({ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false });
  });
  it('the bitrate option caps the profile (smart start "lower quality")', () => {
    expect(buildDeviceProfile(caps('chromium'), { maxBitrate: 15_000_000 }).MaxStreamingBitrate).toBe(15_000_000);
  });
});

describe('playback plan + quality path line', () => {
  it('Tizen + 4K WEB-DL HDR10+ E-AC-3 Atmos → direct play with passthrough', () => {
    const c = caps('tizen');
    const plan = planPlayback(webdl, c);
    expect(plan.decision).toBe('direct');
    const q = describeQualityPath(webdl, plan, c);
    expect(q.line).toBe('Direct play · 2160p HEVC HDR10+ · E-AC-3 Atmos passthrough');
    expect(q.why.join(' ')).toMatch(/bitstreamed/);
  });
  it('Tizen + remux TrueHD Atmos → audio-only transcode to E-AC-3 5.1, video copied', () => {
    const c = caps('tizen');
    const plan = planPlayback(remux, c);
    expect(plan).toMatchObject({ decision: 'audio-transcode', reasons: ['AudioCodecNotSupported'], audioOut: { codec: 'eac3', channels: 6, passthrough: true }, videoOut: { codec: 'hevc', range: 'DOVIWithHDR10' } });
    const q = describeQualityPath(remux, plan, c);
    expect(q.line).toBe('Audio converted (TrueHD Atmos → E-AC-3 5.1) · video untouched');
    expect(q.why.join(' ')).toMatch(/Samsung TVs can't play TrueHD/);
    expect(q.why.join(' ')).toMatch(/cannot encode Atmos/);
    expect(q.why.join(' ')).not.toMatch(/Ethernet port/); // no link cap known (Wi-Fi or unknown)
    const eth = caps('tizen', { ethernet: true });
    expect(describeQualityPath(remux, planPlayback(remux, eth), eth).why.join(' ')).toMatch(/Ethernet port/); // 58 × 1.6 > 0.8 × 94
  });
  it('Tizen + DTS → E-AC-3 5.1 (Samsung has no DTS at all)', () => {
    const q = describeQualityPath(dts, planPlayback(dts, caps('tizen')), caps('tizen'));
    expect(q.line).toBe('Audio converted (DTS-HD MA 5.1 → E-AC-3 5.1) · video untouched');
    expect(q.why.join(' ')).toMatch(/DTS of any kind/);
  });
  it('Tizen + DV profile 5 → rejected (transcode with explanation)', () => {
    const plan = planPlayback(dvP5, caps('tizen'));
    expect(plan.decision).toBe('transcode');
    expect(plan.reasons).toContain('VideoRangeTypeNotSupported');
    expect(describeQualityPath(dvP5, plan, caps('tizen')).why[0]).toMatch(/profile 5/);
  });
  it('Apple + DV profile 5 → direct play', () => {
    expect(planPlayback(dvP5, caps('apple')).decision).toBe('direct');
  });
  it('Chrome + DV remux → audio to AAC 5.1, video copied with the Dolby Vision layer dropped (no re-encode)', () => {
    const c = caps('chromium');
    const plan = planPlayback(remux, c);
    expect(plan.decision).toBe('audio-transcode');
    expect(plan.videoOut).toMatchObject({ codec: 'hevc', range: 'HDR10' });
    expect(plan.audioOut).toEqual({ codec: 'aac', channels: 6, passthrough: false });
    expect(describeQualityPath(remux, plan, c).line).toBe('Audio converted (TrueHD Atmos → AAC 5.1) · video copied (Dolby Vision layer dropped)');
    // the live path agrees: Jellyfin reports VideoRangeTypeNotSupported, but EncodingHelper copies DOVIWithHDR10 for an HDR10 client
    expect(planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8?TranscodeReasons=ContainerNotSupported,VideoRangeTypeNotSupported,AudioCodecNotSupported' }, remux, c).decision).toBe('audio-transcode');
    expect(planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8?TranscodeReasons=VideoRangeTypeNotSupported' }, dvP5, c).decision).toBe('transcode');
  });
  it('Chrome without HEVC → full transcode to 1080p H.264', () => {
    const c = caps('chromium', { hevc: false });
    const plan = planPlayback(webdl, c);
    expect(plan.decision).toBe('transcode');
    expect(describeQualityPath(webdl, plan, c).line).toBe('Transcoding · 1080p H.264 · AAC 5.1');
  });
  it('container-only mismatch → remux (direct stream)', () => {
    const src: SourceInfo = { container: 'mkv', video: { codec: 'h264', width: 1920, range: 'SDR' }, audio: { codec: 'aac', channels: 2 } };
    const c = caps('apple');
    expect(planPlayback(src, c).decision).toBe('remux');
    expect(describeQualityPath(src, planPlayback(src, c), c).line).toMatch(/^Direct stream/);
  });
  it('maps Jellyfin TranscodeReasons from a real TranscodingUrl', () => {
    expect(planFromJellyfin({ SupportsDirectPlay: true })).toEqual({ decision: 'direct', reasons: [] });
    expect(planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8?VideoCodec=hevc&TranscodeReasons=AudioCodecNotSupported' }).decision).toBe('audio-transcode');
    expect(planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8?TranscodeReasons=VideoRangeTypeNotSupported,AudioCodecNotSupported' }).decision).toBe('transcode');
    expect(planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: '/videos/x/master.m3u8?TranscodeReasons=ContainerNotSupported' }).decision).toBe('remux');
  });
  it('every TranscodeReason in Jellyfin 10.11 (TranscodeReason.cs) is mapped and explained', () => {
    // contracts/jellyfin-transcode-reasons.json is extracted from Jellyfin v10.11.11; re-checked against a source checkout when present
    const names = (JSON.parse(readFileSync('contracts/jellyfin-transcode-reasons.json', 'utf8')) as { names: string[] }).names;
    const src = join(EXT, 'jellyfin/MediaBrowser.Model/Session/TranscodeReason.cs');
    if (existsSync(src)) expect([...readFileSync(src, 'utf8').matchAll(/^\s+(\w+) = 1 << \d+,/gm)].map((m) => m[1])).toEqual(names);
    expect(names.length).toBeGreaterThanOrEqual(27);
    expect([...TRANSCODE_REASONS].sort()).toEqual([...names].sort());
    for (const n of names) expect(REASON_TEXT[n as keyof typeof REASON_TEXT]).toBeTruthy();
  });
  it('video vs audio vs container classification follows StreamBuilder (video reasons re-encode video)', () => {
    const t = (r: string) => planFromJellyfin({ SupportsDirectPlay: false, TranscodingUrl: `/videos/x/master.m3u8?TranscodeReasons=${r}` }).decision;
    for (const r of ['VideoProfileNotSupported', 'VideoLevelNotSupported', 'VideoFramerateNotSupported', 'InterlacedVideoNotSupported', 'RefFramesNotSupported', 'AnamorphicVideoNotSupported', 'VideoCodecTagNotSupported', 'VideoBitrateNotSupported', 'SubtitleCodecNotSupported']) expect(t(r)).toBe('transcode');
    for (const r of ['AudioProfileNotSupported', 'AudioSampleRateNotSupported', 'AudioBitDepthNotSupported', 'AudioIsExternal', 'SecondaryAudioNotSupported']) expect(t(r)).toBe('audio-transcode');
    expect(t('NotARealReason')).toBe('remux');
  });
  it('burned-in subtitles say so in the line and in Why?', () => {
    const c = caps('tizen');
    const plan = { ...planPlayback(webdl, c), decision: 'transcode' as const, reasons: ['SubtitleCodecNotSupported' as const], videoOut: { codec: 'hevc', width: 3840, range: 'SDR' } };
    const q = describeQualityPath(webdl, plan, c);
    expect(q.line).toMatch(/^Transcoding · 2160p HEVC · E-AC-3 .* · subtitles burned in$/);
    expect(q.why.join(' ')).toMatch(/burned into the picture/);
  });
  it('audio effects are disabled on passthrough with an explanation', () => {
    expect(audioEffectsAvailable(caps('tizen'), 'eac3', 'direct')).toMatchObject({ ok: false });
    expect(audioEffectsAvailable(caps('tizen'), 'eac3', 'direct').reason).toMatch(/passthrough/);
    expect(audioEffectsAvailable(caps('chromium'), 'aac', 'audio-transcode')).toEqual({ ok: true });
  });
});

describe('live channels', () => {
  it('Dolby Digital goes through where the device plays it; Dolby Digital Plus only where the player reads it in MPEG-TS', () => {
    const tv = { ...caps('generic', { ac3: true, eac3: true }) };
    const app = { ...tv, audio: { ...tv.audio, ac3: true, eac3: true }, hdr: { ...tv.hdr, baseLayer: true } };
    expect(liveAudio(app)).toEqual({ AudioCodec: 'aac,ac3,eac3', MaxAudioChannels: '6' });
    expect(liveAudio(caps('tizen'))).toEqual({ AudioCodec: 'aac,ac3', MaxAudioChannels: '6' }); // hls.js on a Samsung TV
    expect(liveAudio(caps('chromium'))).toEqual({ AudioCodec: 'aac', MaxAudioChannels: '6' });
    expect(liveDolby({ ...app, handheld: true })).toEqual({ ac3: false, eac3: false });
    expect(liveAudio({ ...app, handheld: true })).toEqual({ AudioCodec: 'aac', MaxAudioChannels: '2' });
  });
});

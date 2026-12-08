// Round 6: best-available audio per device, 8K handling in caps / DeviceProfile / quality path.
import { describe, expect, it } from 'vitest';
import { AUDIO_RANK, audioTracksFromStreams, classifyAudio, deviceHandles, hlsCarryOf, pickAudioTrack, type AudioTrackInfo } from '../../shared/quality/audio';
import { capsFromProbe, shieldCaps, WIDTH_4K, WIDTH_8K, type MediaCaps } from '../../shared/quality/caps';
import { describeQualityPath, planPlayback, resLabel, type SourceInfo } from '../../shared/quality/path';
import { buildDeviceProfile, directAudioCodecs } from '../../shared/quality/profile';

const tizen = capsFromProbe('tizen', { ethernet: true });
const tizen8k = capsFromProbe('tizen', { uhd8k: true });
const apple = capsFromProbe('apple', { hevc: true, hevcMain10: true, hdr10: true, dv: true, eac3: true, ac3: true, flac: true });
const chrome = capsFromProbe('chromium', { h264: true, hevc: true, hevcMain10: true, aac: true, opus: true, flac: true, ac3: false, eac3: false });
const edge = capsFromProbe('chromium', { h264: true, hevc: true, hevcMain10: true, aac: true, opus: true, flac: true, ac3: true, eac3: true, dolbyMc: true });
const shield = shieldCaps();

// a typical UHD Blu-ray remux + a streaming release's tracks
const T = {
  truehdAtmos: { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng', isDefault: true },
  dtsx: { index: 2, codec: 'dts', profile: 'DTS-HD MA + DTS:X', channels: 8, language: 'eng' },
  ddpAtmos: { index: 3, codec: 'eac3', profile: 'Dolby Digital Plus + Dolby Atmos', channels: 6, language: 'eng' },
  dtsma: { index: 4, codec: 'dts', profile: 'DTS-HD MA', channels: 8, language: 'eng' },
  truehd: { index: 5, codec: 'truehd', channels: 8, language: 'eng' },
  flac: { index: 6, codec: 'flac', channels: 6, language: 'eng' },
  lpcm: { index: 7, codec: 'pcm_s24le', channels: 8, language: 'eng' },
  hra: { index: 8, codec: 'dts', profile: 'DTS-HD HRA', channels: 8, language: 'eng' },
  dts: { index: 9, codec: 'dts', profile: 'DTS', channels: 6, language: 'eng' },
  ddp: { index: 10, codec: 'eac3', channels: 6, language: 'eng' },
  ac4: { index: 11, codec: 'ac4', channels: 6, language: 'eng' },
  ac3: { index: 12, codec: 'ac3', channels: 6, language: 'eng' },
  opus: { index: 13, codec: 'opus', channels: 6, language: 'eng' },
  aac: { index: 14, codec: 'aac', channels: 2, language: 'eng' },
} satisfies Record<string, AudioTrackInfo>;

describe('audio formats', () => {
  it('classifies codec + Jellyfin profile strings (ffprobe names)', () => {
    expect(classifyAudio(T.truehdAtmos)).toBe('truehd-atmos');
    expect(classifyAudio(T.dtsx)).toBe('dtsx');
    expect(classifyAudio({ codec: 'dts', profile: 'DTS-HD MA + DTS:X IMAX' })).toBe('dtsx');
    expect(classifyAudio(T.ddpAtmos)).toBe('eac3-atmos');
    expect(classifyAudio(T.dtsma)).toBe('dts-hd-ma');
    expect(classifyAudio(T.hra)).toBe('dts-hd-hra');
    expect(classifyAudio({ codec: 'dca', profile: 'DTS-ES' })).toBe('dts');
    expect(classifyAudio(T.lpcm)).toBe('lpcm');
    expect(classifyAudio(T.ac4)).toBe('ac4');
    expect(classifyAudio({ codec: 'eac3', title: 'English DDP5.1 Atmos' })).toBe('eac3-atmos');
  });
  it('ranking: object audio > lossless (all equal) > lossy; TRaSH order TrueHD Atmos > DTS:X > DD+ Atmos', () => {
    expect(AUDIO_RANK['truehd-atmos']).toBeGreaterThan(AUDIO_RANK.dtsx);
    expect(AUDIO_RANK.dtsx).toBeGreaterThan(AUDIO_RANK['eac3-atmos']);
    expect(AUDIO_RANK['eac3-atmos']).toBeGreaterThan(AUDIO_RANK.truehd); // lossy Atmos above lossless non-object (TRaSH)
    expect(new Set([AUDIO_RANK.truehd, AUDIO_RANK['dts-hd-ma'], AUDIO_RANK.flac, AUDIO_RANK.lpcm]).size).toBe(1);
    expect(AUDIO_RANK.lpcm).toBeGreaterThan(AUDIO_RANK['dts-hd-hra']);
    const lossy = ['dts-hd-hra', 'dts', 'eac3', 'ac4', 'ac3', 'opus', 'aac', 'mp3'] as const;
    for (let i = 1; i < lossy.length; i++) expect(AUDIO_RANK[lossy[i - 1]]).toBeGreaterThan(AUDIO_RANK[lossy[i]]);
  });
});

describe('what each client class does with each format', () => {
  // [format, tizen, apple, chrome(no AC-3), edge(E-AC-3), shield] → heard as (null = Jellyfin converts)
  const M: [AudioTrackInfo, ...(string | null)[]][] = [
    [T.truehdAtmos, null, null, null, null, 'truehd-atmos'],
    [T.dtsx, null, null, null, null, 'dtsx'],
    [T.ddpAtmos, 'eac3-atmos', 'eac3-atmos', null, 'eac3', 'eac3-atmos'],
    [T.dtsma, null, null, null, null, 'dts-hd-ma'],
    [T.truehd, null, null, null, null, 'truehd'],
    [T.flac, null, 'flac', 'flac', 'flac', 'flac'],
    [T.lpcm, 'lpcm', 'lpcm', null, null, 'lpcm'],
    [T.hra, null, null, null, null, 'dts-hd-hra'],
    [T.dts, null, null, null, null, 'dts'],
    [T.ddp, 'eac3', 'eac3', null, 'eac3', 'eac3'],
    [T.ac4, 'ac4', null, null, null, null],
    [T.ac3, 'ac3', 'ac3', null, 'ac3', 'ac3'],
    [T.opus, 'opus', null, 'opus', 'opus', 'opus'],
    [T.aac, 'aac', 'aac', 'aac', 'aac', 'aac'],
  ];
  const devices: [string, MediaCaps][] = [['tizen', tizen], ['apple', apple], ['chrome', chrome], ['edge', edge], ['shield', shield]];
  for (const [track, ...want] of M)
    it(`${classifyAudio(track)} (${track.channels}ch)`, () => {
      devices.forEach(([name, caps], i) => {
        const h = deviceHandles(caps, classifyAudio(track), track.channels);
        expect(h?.as ?? null, `${name}`).toBe(want[i]);
      });
    });
  it('passthrough devices bitstream (Tizen eARC, Shield HDMI); browsers decode', () => {
    expect(deviceHandles(tizen, 'eac3-atmos')?.mode).toBe('bitstream');
    expect(deviceHandles(shield, 'truehd-atmos')?.mode).toBe('bitstream');
    expect(deviceHandles(apple, 'eac3-atmos')?.mode).toBe('decode');
    expect(deviceHandles(chrome, 'flac')?.mode).toBe('decode');
  });
});

describe('best-available track selection', () => {
  const remux = [T.truehdAtmos, T.dtsma, T.ddp, T.ac3, { ...T.aac, index: 20, title: 'Director’s commentary' }];
  it('Shield: TrueHD Atmos; DTS:X when there is no TrueHD Atmos; DD+ Atmos beats lossless non-object', () => {
    expect(pickAudioTrack(remux, shield)).toMatchObject({ index: 1, heard: 'truehd-atmos', mode: 'bitstream' });
    expect(pickAudioTrack([T.dtsma, T.dtsx, T.ac3], shield)).toMatchObject({ index: 2, heard: 'dtsx' });
    expect(pickAudioTrack([T.truehd, T.ddpAtmos], shield)?.index).toBe(3);
    expect(pickAudioTrack([T.flac, T.dtsma, T.ac3], shield)?.heard).toMatch(/flac|dts-hd-ma/);
  });
  it('Samsung S95: never TrueHD/DTS — DD+ Atmos when the file has it, else E-AC-3, LPCM before lossy', () => {
    expect(pickAudioTrack([T.truehdAtmos, T.ddpAtmos, T.ac3], tizen)).toMatchObject({ index: 3, heard: 'eac3-atmos', mode: 'bitstream' });
    expect(pickAudioTrack(remux, tizen)).toMatchObject({ index: 10, heard: 'eac3' });
    expect(pickAudioTrack([T.lpcm, T.ddp], tizen)?.index).toBe(7);
    expect(pickAudioTrack([T.ac4, T.ac3], tizen)?.index).toBe(11);
  });
  it('Chrome without AC-3: FLAC / Opus / AAC; nothing playable → the best source is converted (TrueHD Atmos → AAC)', () => {
    expect(pickAudioTrack([T.ac3, T.flac, T.aac], chrome)?.index).toBe(6);
    expect(pickAudioTrack([T.truehdAtmos, T.dtsma], chrome)).toMatchObject({ index: 1, mode: 'convert', heard: 'aac' });
    expect(pickAudioTrack([T.truehdAtmos, T.dtsma], tizen)).toMatchObject({ index: 1, mode: 'convert', heard: 'eac3' });
  });
  it('language preference wins over quality; commentary is never picked automatically', () => {
    const tracks: AudioTrackInfo[] = [
      { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng', isDefault: true },
      { index: 2, codec: 'ac3', channels: 6, language: 'spa' },
      { index: 3, codec: 'eac3', profile: 'Dolby Digital Plus + Dolby Atmos', channels: 6, language: 'eng', title: 'Commentary with the director' },
      { index: 4, codec: 'eac3', channels: 6, language: 'eng' },
    ];
    expect(pickAudioTrack(tracks, shield, { languages: ['es'] })?.index).toBe(2);
    expect(pickAudioTrack(tracks, shield, { languages: ['eng'] })?.index).toBe(1);
    expect(pickAudioTrack(tracks, tizen, { languages: ['en'] })?.index).toBe(4); // not the Atmos commentary
    expect(pickAudioTrack(tracks, tizen, { languages: ['jpn'] })?.index).toBe(4); // unknown preference → default track's language
    // no preference: a playable dub never beats the original language that needs converting
    expect(pickAudioTrack([T.truehdAtmos, { ...T.aac, index: 2, language: 'spa' }], chrome)).toMatchObject({ index: 1, mode: 'convert' });
  });
  it('7.1 before 5.1 within the same format; Jellyfin MediaStreams map to tracks', () => {
    expect(pickAudioTrack([{ ...T.lpcm, index: 1, channels: 6 }, { ...T.lpcm, index: 2, channels: 8 }], tizen)?.index).toBe(2);
    expect(audioTracksFromStreams([{ Type: 'Video', Index: 0 }, { Type: 'Audio', Index: 1, Codec: 'truehd', Profile: 'Dolby TrueHD + Dolby Atmos', Channels: 8, Language: 'eng', IsDefault: true }])).toEqual([
      { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng', title: undefined, isDefault: true },
    ]);
    expect(pickAudioTrack([], tizen)).toBeUndefined();
  });
});

describe('8K', () => {
  const src8k: SourceInfo = { container: 'mkv', video: { codec: 'hevc', width: 7680, height: 4320, range: 'HDR10', bitDepth: 10 }, audio: { codec: 'eac3', channels: 6, atmos: true }, bitrateMbps: 80 };
  it('caps: 8K only when the device reports it (Samsung 8K panel / MediaCapabilities 7680×4320); UHD Samsung stays 4K', () => {
    expect(tizen.video.maxWidth).toBe(WIDTH_4K);
    expect(tizen8k.video.maxWidth).toBe(WIDTH_8K);
    expect(capsFromProbe('chromium', { uhd8k: true, hevc: true }).video.maxWidth).toBe(WIDTH_8K);
    expect(capsFromProbe('chromium', { uhd: false }).video.maxWidth).toBe(1920);
  });
  it('DeviceProfile caps Width/Height at the panel: 4K TV ≤ 3840×2160, 8K TV ≤ 7680×4320', () => {
    const cond = (c: MediaCaps, prop: string) => buildDeviceProfile(c).CodecProfiles.find((p) => p.Codec === 'hevc')!.Conditions.find((x) => x.Property === prop)!.Value;
    expect([cond(tizen, 'Width'), cond(tizen, 'Height')]).toEqual(['3840', '2160']);
    expect([cond(tizen8k, 'Width'), cond(tizen8k, 'Height')]).toEqual(['7680', '4320']);
  });
  it('an 8K file on a 4K TV is a (heavy) transcode and the quality path says so and offers the 4K version; on an 8K TV it direct-plays', () => {
    const on4k = planPlayback(src8k, tizen);
    expect(on4k.decision).toBe('transcode');
    expect(on4k.reasons).toContain('VideoResolutionNotSupported');
    const q = describeQualityPath(src8k, on4k, tizen);
    expect(q.offer).toBe('request-4k');
    expect(q.line).toMatch(/8K file on a 4K screen/);
    expect(q.why[0]).toMatch(/scale 8K down in real time/);
    const on8k = planPlayback(src8k, tizen8k);
    expect(on8k.decision).toBe('direct');
    expect(describeQualityPath(src8k, on8k, tizen8k).offer).toBeUndefined();
    expect(resLabel(7680)).toBe('4320p (8K)');
  });
  it('direct-play audio list per class declares every format the class plays', () => {
    expect(directAudioCodecs(shield)).toBe('aac,mp3,ac3,eac3,opus,flac,pcm_s16le,pcm_s24le,pcm_bluray,truehd,dts,dca');
    expect(directAudioCodecs(tizen)).not.toMatch(/truehd|dts|flac/);
    expect(directAudioCodecs(chrome)).toBe('aac,mp3,opus,flac');
  });
});

describe('Android TV shell, Soundbar audio: Dolby Digital 5.1 (rear speakers that crackle with DD+ / Atmos)', () => {
  // what clients/android-tv/core CapabilityMapper reports in SoundOutput.DOLBY_DIGITAL: only AC-3 passes through
  const dd: MediaCaps = { ...shield, audio: { ...shield.audio, eac3: false, eac3Atmos: false, truehd: false, dts: false, dtsHd: false, ac4: false, maxChannels: 6 }, losslessBitstream: false, passthrough: true };
  const src: SourceInfo = { container: 'mkv', video: { codec: 'hevc', width: 3840, height: 2160, range: 'HDR10', bitDepth: 10 }, audio: { codec: 'eac3', channels: 6, atmos: true }, bitrateMbps: 40 };
  it('converts DD+ Atmos / TrueHD to Dolby Digital 5.1 passed through, video still copied', () => {
    const plan = planPlayback(src, dd);
    expect(plan.decision).toBe('audio-transcode');
    expect(plan.audioOut).toMatchObject({ codec: 'ac3', channels: 6, passthrough: true });
    expect(plan.videoOut.codec).toBe('hevc');
    const prof = buildDeviceProfile(dd);
    expect(prof.TranscodingProfiles[0]!.AudioCodec).toBe('ac3,aac');
    expect(prof.TranscodingProfiles[0]!.MaxAudioChannels).toBe('6');
    expect(directAudioCodecs(dd).split(',')).not.toContain('eac3');
  });
  it('the track pick prefers a real AC-3 track, else names the conversion', () => {
    expect(pickAudioTrack([T.ddpAtmos, T.ac3], dd)).toMatchObject({ index: T.ac3.index, heard: 'ac3', mode: 'bitstream' });
    expect(pickAudioTrack([T.truehdAtmos], dd)).toMatchObject({ mode: 'convert', heard: 'ac3' });
  });
  it('a browser with AC-3 decode but no passthrough keeps AAC as its conversion target', () => {
    const web: MediaCaps = { ...dd, passthrough: false };
    expect(planPlayback(src, web).audioOut.codec).toBe('aac');
  });
});

describe('a remux (HLS) picks a track it carries as is (Spider-Man, 8 Dec)', () => {
  // Spider-Man: TrueHD Atmos 7.1 first, the disc's English Dolby Digital 5.1, a Portuguese DD+ marked default
  const spidey: AudioTrackInfo[] = [
    { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng' },
    { index: 2, codec: 'ac3', channels: 6, language: 'eng' },
    { index: 3, codec: 'eac3', channels: 6, language: 'por', isDefault: true },
  ];
  const url = '/videos/x/master.m3u8?VideoCodec=hevc&AudioCodec=eac3,ac3,aac&AudioStreamIndex=1&AudioChannels=6&SegmentContainer=mp4';
  it('reads the carried codecs and channels from the transcode URL', () => {
    expect(hlsCarryOf(url)).toEqual({ codecs: ['eac3', 'ac3', 'aac'], maxChannels: 6 });
    expect(hlsCarryOf('/videos/x/stream?static=true')).toBeUndefined();
  });
  it('a device that bitstreams TrueHD from the file still gets the English Dolby Digital in a remux', () => {
    expect(pickAudioTrack(spidey, shield)!.index).toBe(1); // direct play: TrueHD Atmos
    const p = pickAudioTrack(spidey, shield, { carry: hlsCarryOf(url) })!;
    expect(p.index).toBe(2);
    expect(p.mode).not.toBe('convert');
  });
  it('never trades the language for a carried track; with nothing carried it converts the best source', () => {
    const onlyTrueHd = [spidey[0], spidey[2]];
    const p = pickAudioTrack(onlyTrueHd, shield, { carry: hlsCarryOf(url) })!;
    expect(p.index).toBe(1);
    expect(p.mode).toBe('convert');
  });
  it('a 7.1 E-AC-3 track over the carried channel count is not carried as is', () => {
    const p = pickAudioTrack([{ index: 1, codec: 'eac3', channels: 8, language: 'eng' }, { index: 2, codec: 'ac3', channels: 6, language: 'eng' }], shield, { carry: { codecs: ['eac3', 'ac3'], maxChannels: 6 } })!;
    expect(p.index).toBe(2);
  });
});

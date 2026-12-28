// Every device with every Soundbar audio choice, against every kind of film sound. Whatever the file holds, what reaches the device must be
// something it plays, and the parts that decide it (Jellyfin's profile, the track picker, the rendition planner, the TV app's file check)
// must agree: a disagreement is silence, or a conversion nobody asked for.
import { describe, expect, it } from 'vitest';
import { classifyAudio, deviceHandles, pickAudioTrack } from '../../shared/quality/audio';
import { capsFromProbe, shieldCaps, webOsCaps, withSpeakers, withTvSound, type MediaCaps } from '../../shared/quality/caps';
import { buildDeviceProfile, nativeDirectOk, transcodeAudioTarget } from '../../shared/quality/profile';
import { planRenditions } from '../../server/src/playback/renditionplan';

const web = { h264: true, hevc: true, hevcMain10: true, aac: true, opus: true, flac: true };
/** the Android TV app: `audio` as core/Caps.kt sends it for that box and choice */
const box = (audio: Partial<MediaCaps['audio']>, more: Partial<MediaCaps> = {}): MediaCaps => {
  const s = shieldCaps();
  return { ...s, nativeHls: true, hdr: { ...s.hdr, baseLayer: true }, audio: { ...s.audio, truehd: false, dts: false, dtsHd: false, ac4: false, ...audio }, losslessBitstream: false, containers: ['mkv', 'mp4', 'm4v', 'ts', 'mov', 'webm'], ...more };
};
const lg = webOsCaps(capsFromProbe('chromium', web), { supported4k: true, hevcMain10: true, ac3: true, eac3: true });
const tizen = capsFromProbe('tizen', {});
const chrome = capsFromProbe('chromium', web);
const DEVICES: Record<string, MediaCaps> = {
  'Zidoo + soundbar, best': box({ truehd: true, dts: true, dtsHd: true }, { losslessBitstream: true }),
  'Zidoo, Dolby Digital': box({ eac3: false, eac3Atmos: false, maxChannels: 6 }),
  'Zidoo, PCM': box({ eac3Atmos: false }, { passthrough: false }),
  'Fire TV / Google TV + soundbar': box({}),
  'Fire TV / Google TV on a stereo TV': box({ ac3: false, eac3: false, eac3Atmos: false, maxChannels: 2 }, { passthrough: false }),
  Samsung: tizen, 'Samsung, Dolby Digital': withTvSound(tizen, 'dd'), 'Samsung, PCM': withTvSound(tizen, 'pcm'),
  LG: lg, 'LG, Dolby Digital': withTvSound(lg, 'dd'), 'LG, PCM': withTvSound(lg, 'pcm'),
  'Safari on a Mac': capsFromProbe('apple', web), iPhone: { ...capsFromProbe('apple', { ...web, nativeHls: false }), handheld: true, phone: true },
  'Chrome, two speakers': withSpeakers(chrome, 2, 'Windows'), 'Chrome, 5.1': withSpeakers(chrome, 6, 'Windows'),
  'Edge with Dolby': capsFromProbe('chromium', { ...web, ac3: true, eac3: true, dolbyMc: true }), Firefox: withSpeakers(capsFromProbe('generic', web), 2, 'Windows'),
};
const SOUNDS: [name: string, codec: string, profile: string, channels: number][] = [
  ['TrueHD Atmos 7.1', 'truehd', 'Dolby TrueHD + Dolby Atmos', 8], ['TrueHD 5.1', 'truehd', '', 6], ['DTS:X', 'dts', 'DTS-HD MA + DTS:X', 8], ['DTS-HD MA 7.1', 'dts', 'DTS-HD MA', 8], ['DTS 5.1', 'dts', 'DTS', 6],
  ['DTS Express', 'dts', 'DTS Express', 6], ['DD+ Atmos', 'eac3', 'Dolby Digital Plus + Dolby Atmos', 6], ['DD+ 7.1', 'eac3', '', 8], ['DD+ 2.0', 'eac3', '', 2], ['DD 5.1', 'ac3', '', 6], ['DD mono', 'ac3', '', 1], ['AC-4', 'ac4', '', 6],
  ['AAC 2.0', 'aac', 'LC', 2], ['AAC 5.1', 'aac', 'LC', 6], ['AAC 7.1', 'aac', 'LC', 8], ['HE-AAC', 'aac', 'HE-AAC', 2], ['FLAC 2.0', 'flac', '', 2], ['FLAC 5.1', 'flac', '', 6], ['FLAC 7.1', 'flac', '', 8],
  ['PCM 7.1', 'pcm_s24le', '', 8], ['Blu-ray PCM', 'pcm_bluray', '', 6], ['Opus 5.1', 'opus', '', 6], ['Opus 7.1', 'opus', '', 8], ['MP3', 'mp3', '', 2], ['MP2', 'mp2', '', 2], ['Vorbis 5.1', 'vorbis', '', 6], ['Apple Lossless', 'alac', '', 2],
];

/** would Jellyfin send this file's sound as it is, by the profile we give it? */
function jellyfinDirect(c: MediaCaps, codec: string, profile: string, channels: number): boolean {
  const p = buildDeviceProfile(c);
  const file = p.DirectPlayProfiles.find((x) => x.Container === (c.containers.includes('mkv') ? 'mkv' : 'mp4'))!;
  if (!file.AudioCodec!.split(',').includes(codec)) return false;
  const rules = p.CodecProfiles.filter((x) => x.Type === 'VideoAudio' && x.Codec.split(',').includes(codec)).flatMap((x) => x.Conditions);
  return rules.every((r) => (r.Property === 'AudioChannels' ? channels <= Number(r.Value) : r.Condition === 'NotEquals' ? profile !== r.Value : r.Value.split('|').includes(profile)));
}

describe.each(Object.entries(DEVICES))('sound on %s', (_name, c) => {
  const target = transcodeAudioTarget(c);
  const hls = buildDeviceProfile(c).TranscodingProfiles.at(-1)!.AudioCodec.split(',');
  // (FLAC only where our own player feeds the browser's decoder: lossless stereo stays lossless there)
  const plays = (codec: string) => codec === 'aac' || (codec === 'flac' ? c.audio.flac && target.codec === 'aac' : !!deviceHandles(c, codec === 'eac3' ? 'eac3' : codec === 'ac3' ? 'ac3' : 'other', 6));

  it('is converted to something this device plays', () => {
    expect(plays(target.codec), target.codec).toBe(true);
    expect(hls[0]).toBe(target.codec);
  });

  it.each(SOUNDS)('%s', (_sound, codec, profile, channels) => {
    const t = { index: 1, codec, profile, channels, language: 'eng' };
    const handled = deviceHandles(c, classifyAudio(t), channels);
    // sent as it is, only what the device plays
    if (jellyfinDirect(c, codec, profile, channels)) expect(handled, 'the file is sent as it is').not.toBeNull();
    // the TV app: sent as it is exactly when it plays, so nothing is converted for no reason
    if (c.hdr.baseLayer) expect(nativeDirectOk(c, { container: 'mkv', video: { codec: 'hevc', bitDepth: 10, range: 'HDR10', width: 3840 }, audio: t })).toBe(!!handled);
    // inside a stream: copied only when it plays; made otherwise, with every speaker the output has
    const { codec: made, tracks } = planRenditions([{ index: 1, codec, profile, channels, sampleRate: 48_000, bitDepth: 24 }], 1, c, { maxChannels: target.channels, carry: hls, container: 'mkv' });
    const r = tracks.get(1)!;
    if (r.copy) expect(hls).toContain(codec);
    else {
      expect(plays(made), made).toBe(true);
      expect(r.channels).toBe(Math.min(channels, target.channels));
    }
    // and the picker names what is heard
    const pick = pickAudioTrack([t], c)!;
    expect(pick.mode === 'convert').toBe(!handled);
    if (pick.mode === 'convert') expect(pick.heard).toBe(target.codec);
  });

  it('a Dolby Digital copy is taken over lossless sound this device would need converted', () => {
    if (c.passthrough === false || !deviceHandles(c, 'ac3', 6) || deviceHandles(c, 'truehd', 8)) return;
    const tracks = [{ index: 1, codec: 'truehd', profile: '', channels: 8, language: 'eng' }, { index: 2, codec: 'ac3', profile: '', channels: 6, language: 'eng' }];
    expect(pickAudioTrack(tracks, c)!.index).toBe(2);
  });
});

it('the Zidoo with the soundbar converts no film sound that has a lossless or Atmos track', () => {
  const c = DEVICES['Zidoo + soundbar, best']!;
  for (const [n, codec, profile, channels] of SOUNDS.slice(0, 5)) expect(deviceHandles(c, classifyAudio({ codec, profile }), channels)?.mode, n).toBe('bitstream');
});

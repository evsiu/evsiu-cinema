// Two speakers or headphones on a browser: the server folds the surround (level and balance: speakers.test.ts), not the browser, whose own
// fold is too quiet (Firefox) or passes full scale (Chrome). A surround output keeps its 5.1.
import { describe, expect, it } from 'vitest';
import { capsFromProbe, withSpeakers } from '../../shared/quality/caps';
import { buildDeviceProfile, liveAudio, transcodeAudioTarget } from '../../shared/quality/profile';
import { jellyfinConvertsAudio, multiAudioGate } from '../../server/src/playback/play-latency';
import { planRenditions } from '../../server/src/playback/renditionplan';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:142.0) Gecko/20100101 Firefox/142.0';
const chrome = capsFromProbe('chromium', { h264: true, aac: true, flac: true, opus: true });
const firefox = capsFromProbe('generic', { h264: true, aac: true, flac: true, opus: true });
const aacLimit = (c: typeof chrome) => buildDeviceProfile(c).CodecProfiles.find((p) => p.Codec === 'aac')!.Conditions[0]!.Value;

describe('how many speakers a browser plays to', () => {
  it('two speakers get the server\'s stereo, for films and live channels', () => {
    for (const c of [withSpeakers(chrome, 2, WIN), withSpeakers(firefox, 2, FIREFOX), withSpeakers(chrome, 1, WIN)]) {
      expect(transcodeAudioTarget(c)).toEqual({ codec: 'aac', channels: 2 });
      expect(liveAudio(c).MaxAudioChannels).toBe('2');
      expect(aacLimit(c)).toBe('2');
    }
  });
  it('a surround output, no answer, and Chrome on Linux (which always says 2) keep 5.1', () => {
    for (const c of [withSpeakers(chrome, 6, WIN), withSpeakers(chrome, 8, WIN), withSpeakers(chrome, 0, WIN), withSpeakers(chrome, 2, LINUX), withSpeakers(firefox, 6, FIREFOX), chrome]) {
      expect(transcodeAudioTarget(c)).toEqual({ codec: 'aac', channels: 6 });
      expect(aacLimit(c)).toBe('6');
    }
  });
  it('Dolby stays Dolby (Safari, Edge, Samsung), and a TV box plays AAC 5.1 files as they are', () => {
    const edge = capsFromProbe('chromium', { h264: true, eac3: true, ac3: true, dolbyMc: true });
    for (const c of [edge, capsFromProbe('apple', { h264: true }), capsFromProbe('tizen', {})]) {
      expect(withSpeakers(c, 2, WIN)).toBe(c);
      expect(transcodeAudioTarget(c)).toEqual({ codec: 'eac3', channels: 6 });
    }
    const box = { ...firefox, hdr: { ...firefox.hdr, baseLayer: true }, audio: { ...firefox.audio, maxChannels: 2 } };
    expect(aacLimit(box)).toBe('6');
    // a box that counts two speakers, rightly or not, still gets 5.1 when its sound is converted
    expect(transcodeAudioTarget(box)).toEqual({ codec: 'aac', channels: 6 });
  });
  it('AAC 5.1 for two speakers is the server\'s conversion too, not Jellyfin\'s', () => {
    const url = '/videos/1/master.m3u8?SegmentContainer=mp4&AudioCodec=aac,opus,flac&TranscodingMaxAudioChannels=2';
    expect(jellyfinConvertsAudio(url, 'aac', 6)).toBe(true);
    expect(jellyfinConvertsAudio(url, 'aac', 2)).toBe(false);
    expect(jellyfinConvertsAudio(url.replace('=2', '=6'), 'aac', 6)).toBe(false);
    expect(multiAudioGate({ protocol: 'hls', isLive: false, preview: false, transcodingUrl: url, path: '/f.mkv', audioTracks: 1, audioCodec: 'aac', audioChannels: 6 })).toBeNull();
    const plan = planRenditions([{ index: 1, codec: 'aac', profile: 'LC', channels: 6, sampleRate: 48_000 }], 1, withSpeakers(chrome, 2, WIN), { maxChannels: 2, carry: ['aac', 'opus', 'flac'], container: 'mkv' });
    expect(plan.tracks.get(1)).toEqual({ copy: false, channels: 2 });
  });
});

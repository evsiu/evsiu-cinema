import { describe, expect, it } from 'vitest';
import { distinctAudioTracks, soundName, type AudioTrackInfo } from '../../shared/quality/audio';
import { capsFromProbe } from '../../shared/quality/caps';
import { tracksFrom } from '../../server/src/catalog/map';
import { nativeHlsAudioOrdinal } from '../../web/src/player/nativeAudio';

const chrome = capsFromProbe('chromium', { h264: true, aac: true, ac3: false, eac3: false });
const apple = capsFromProbe('apple', { hevc: true, eac3: true, ac3: true });
// Spider-Man: English TrueHD Atmos 7.1, English Dolby Digital 5.1, Spanish DD 5.1, a commentary in English
const spider: AudioTrackInfo[] = [
  { index: 1, codec: 'truehd', profile: 'Dolby TrueHD + Dolby Atmos', channels: 8, language: 'eng', isDefault: true },
  { index: 2, codec: 'ac3', channels: 6, language: 'eng' },
  { index: 3, codec: 'ac3', channels: 6, language: 'spa' },
  { index: 4, codec: 'ac3', channels: 2, language: 'eng', title: 'Commentary with the director' },
];

describe('one audio track per language (no "English 1" / "English 2")', () => {
  it('hides the second English track, keeps other languages and every commentary', () => {
    const keep = distinctAudioTracks(spider, apple);
    expect([...keep].filter((i) => i === 1 || i === 2)).toHaveLength(1);
    expect(keep.has(3)).toBe(true);
    expect(keep.has(4)).toBe(true);
    expect(keep.size).toBe(3);
  });
  it('the track playing now always stays listed', () => {
    expect(distinctAudioTracks(spider, chrome, { keep: 2 }).has(2)).toBe(true);
    expect(distinctAudioTracks(spider, chrome, { keep: 1 }).has(1)).toBe(true);
  });
  it('tracks with no language are never merged', () => {
    const und: AudioTrackInfo[] = [{ index: 1, codec: 'aac', channels: 2 }, { index: 2, codec: 'aac', channels: 6 }];
    expect(distinctAudioTracks(und, chrome).size).toBe(2);
  });
});

describe('labels', () => {
  it('names the sound in plain words', () => {
    expect(soundName(spider[0]!)).toBe('Dolby Atmos');
    expect(soundName(spider[1]!)).toBe('Dolby Digital 5.1');
    expect(soundName({ codec: 'eac3', channels: 6 })).toBe('Dolby Digital Plus 5.1');
    expect(soundName({ codec: 'aac', channels: 2 })).toBe('Stereo');
  });
  it('a listed duplicate reads "English · Dolby Atmos", never "English 2"', () => {
    const streams = [
      { Type: 'Audio', Index: 1, Codec: 'truehd', Profile: 'Dolby TrueHD + Dolby Atmos', Channels: 8, Language: 'eng', DisplayTitle: 'English - Dolby TrueHD + Dolby Atmos 7.1' },
      { Type: 'Audio', Index: 2, Codec: 'ac3', Channels: 6, Language: 'eng', DisplayTitle: 'English - Dolby Digital - 5.1' },
      { Type: 'Audio', Index: 3, Codec: 'ac3', Channels: 6, Language: 'spa', DisplayTitle: 'Spanish - Dolby Digital - 5.1' },
    ] as never;
    expect(tracksFrom(undefined, streams, (u) => u).audio.map((a) => a.label)).toEqual(['English · Dolby Atmos', 'English · Dolby Digital 5.1', 'Spanish']);
    expect(tracksFrom(undefined, streams, (u) => u, undefined, new Set([2, 3])).audio.map((a) => [a.index, a.label])).toEqual([[2, 'English'], [3, 'Spanish']]);
  });
});

describe('native HLS (Safari) switches audio in place', () => {
  const session = [{ index: 2, language: 'eng', label: 'English' }, { index: 3, language: 'spa', label: 'Spanish' }];
  it('maps by rendition NAME', () => {
    expect(nativeHlsAudioOrdinal([{ label: 'English', language: 'en' }, { label: 'Spanish', language: 'es' }], session, 3)).toBe(1);
    expect(nativeHlsAudioOrdinal([{ label: 'Spanish', language: 'es' }, { label: 'English', language: 'en' }], session, 3)).toBe(0);
  });
  it('falls back to the position rule, and refuses when unsure', () => {
    expect(nativeHlsAudioOrdinal([{ label: '', language: 'en' }, { label: '', language: 'es' }], session, 3)).toBe(1);
    expect(nativeHlsAudioOrdinal([{ label: 'English', language: 'en' }], session, 3)).toBe(-1);
    expect(nativeHlsAudioOrdinal([{ label: 'English', language: 'en' }, { label: 'English', language: 'en' }], [{ index: 2, language: 'eng', label: 'English' }, { index: 5, language: 'eng', label: 'English' }], 5)).toBe(-1);
  });
});

// server/src/playback/renditionplan.ts: which languages of a film are sent untouched, and what the others are made into.
import { describe, expect, it } from 'vitest';
import { capsFromProbe, webOsCaps, type ClientClass } from '../../shared/quality/caps';
import { audioCodecArgs } from '../../server/src/playback/audiohls';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { planRenditions, type PlanTrack } from '../../server/src/playback/renditionplan';
import { PROBES } from '../fixtures/probes';

const caps = (c: ClientClass, over = {}) => capsFromProbe(c, { ...PROBES[c], ...over });
const t = (index: number, codec: string, channels: number, profile?: string, sampleRate = 48_000): PlanTrack => ({ index, codec, channels, profile, sampleRate });
const plan = (tracks: PlanTrack[], selected: number, c: ReturnType<typeof caps>, container = 'mkv') =>
  planRenditions(tracks, selected, c, { maxChannels: 6, carry: buildDeviceProfile(c).TranscodingProfiles[0]!.AudioCodec.split(','), container });

describe('planRenditions', () => {
  const lg = webOsCaps(caps('chromium'), { supported4k: true, hevcMain10: true, hdr10: true, eac3: true } as never);
  it('Dolby Digital Plus Atmos on a TV that takes it is copied, and the other language is made to match', () => {
    const p = plan([t(1, 'eac3', 6, 'Dolby Digital Plus + Dolby Atmos'), t(2, 'ac3', 6), t(3, 'aac', 2, 'LC')], 1, lg);
    expect(p.codec).toBe('eac3');
    expect(p.tracks.get(1)).toEqual({ copy: true, channels: 6 });
    expect(p.tracks.get(2)).toEqual({ copy: false, channels: 6 });
    expect(p.tracks.get(3)).toEqual({ copy: false, channels: 2 });
  });
  it('a stereo pick never folds the other language\'s 5.1', () => {
    const p = plan([t(1, 'dts', 6), t(2, 'aac', 2, 'LC')], 2, caps('chromium'));
    expect(p.codec).toBe('aac');
    expect(p.tracks.get(1)).toEqual({ copy: false, channels: 6 });
    expect(p.tracks.get(2)).toEqual({ copy: true, channels: 2 });
  });
  it('lossless stereo (anime) stays lossless in a browser that plays FLAC; surround does not', () => {
    expect(plan([t(1, 'flac', 2), t(2, 'flac', 2)], 1, caps('chromium')).codec).toBe('flac');
    expect(plan([t(1, 'flac', 2), t(2, 'flac', 6)], 1, caps('chromium')).codec).toBe('aac');
    expect(plan([t(1, 'flac', 2)], 1, caps('apple')).codec).not.toBe('flac');
  });
  it('only copies what every job cuts at the same frames: 48 kHz LC tracks of a Matroska file', () => {
    const c = caps('chromium');
    const copies = (tr: PlanTrack, container?: string) => plan([tr], tr.index, c, container).tracks.get(tr.index)!.copy;
    expect(copies(t(1, 'aac', 2, 'LC'))).toBe(true);
    expect(copies(t(1, 'aac', 2, 'HE-AAC'))).toBe(false);
    expect(copies(t(1, 'aac', 2, 'LC', 44_100))).toBe(false);
    expect(copies(t(1, 'aac', 2, 'LC'), 'mov,mp4,m4a')).toBe(false);
  });
  it('a device that takes no Dolby gets none copied', () => {
    const p = plan([t(1, 'eac3', 6), t(2, 'eac3', 6)], 1, caps('chromium', { eac3: false, dolbyMc: false }));
    expect(p.codec).toBe('aac');
    expect([...p.tracks.values()].some((x) => x.copy)).toBe(false);
  });
  it('a stereo AAC pick is copied on a Dolby TV too, unless another language would lose its 5.1', () => {
    expect(plan([t(1, 'aac', 2, 'LC'), t(2, 'ac3', 2)], 1, lg)).toMatchObject({ codec: 'aac' });
    expect(plan([t(1, 'aac', 2, 'LC'), t(2, 'ac3', 6)], 1, lg)).toMatchObject({ codec: 'eac3' });
  });
  it('odd layouts go to one every player knows', () => {
    const p = plan([t(1, 'dts', 5), t(2, 'dts', 3), t(3, 'dts', 1), t(4, 'dts', 8)], 1, caps('chromium'));
    expect([1, 2, 3, 4].map((i) => p.tracks.get(i)!.channels)).toEqual([6, 2, 1, 6]);
  });
  it('FLAC: every language at one sample depth, the deepest lossless one (Samsung 2022 TVs stop for good when a switch changes it)', () => {
    const chrome = caps('chromium', { flac: true });
    const d = (...tr: PlanTrack[]) => planRenditions(tr, 1, chrome, { maxChannels: 6, carry: ['aac', 'flac'], container: 'mkv' });
    expect(d({ ...t(1, 'flac', 2), bitDepth: 16 }, t(2, 'opus', 2))).toMatchObject({ codec: 'flac', bits: 16 });
    expect(d({ ...t(1, 'flac', 2), bitDepth: 16 }, { ...t(2, 'flac', 2), bitDepth: 24 }).bits).toBe(24);
    expect(d({ ...t(1, 'flac', 2), bitDepth: 24 }, t(2, 'aac', 2)).bits).toBe(24);
    expect(audioCodecArgs('flac', 2, 16)).toContain('s16');
    expect(audioCodecArgs('flac', 2, 24).join(' ')).toContain('-bits_per_raw_sample 24'); // else 32-bit FLAC
  });
});

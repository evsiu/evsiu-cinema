// A film's own file on an LG (web/src/quality/fileDirect.ts): believed until it fails, asked again after a month, never doubted once one played.
import { describe, expect, it } from 'vitest';
import { capsFromProbe, webOsCaps } from '../../shared/quality/caps';
import { buildDeviceProfile } from '../../shared/quality/profile';
import { fileDirectOff, noteFileDirect, withoutFiles } from '../../web/src/quality/fileDirect';
import { PROBES } from '../fixtures/probes';

const kv = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const DAY = 86_400_000;

describe('fileDirect', () => {
  it('off for a month after a refusal, on again after', () => {
    const s = kv();
    expect(fileDirectOff(s, 0)).toBe(false);
    noteFileDirect(false, s, 1000);
    expect(fileDirectOff(s, 1000 + 29 * DAY)).toBe(true);
    expect(fileDirectOff(s, 1000 + 31 * DAY)).toBe(false);
  });
  it('once a file played, one bad file changes nothing for the others', () => {
    const s = kv();
    noteFileDirect(true, s, 1000);
    noteFileDirect(false, s, 2000);
    expect(fileDirectOff(s, 3000)).toBe(false);
  });
  it('a file that plays later clears an earlier refusal', () => {
    const s = kv();
    noteFileDirect(false, s, 1000);
    noteFileDirect(true, s, 2000);
    expect(fileDirectOff(s, 3000)).toBe(false);
  });
});

describe('the LG profile', () => {
  const lg = (p: { hevc: boolean; dolby: boolean }) => webOsCaps(capsFromProbe('chromium', { ...PROBES.chromium, hevc: p.hevc, hevcMain10: p.hevc }), { supported4k: p.hevc, hevcMain10: p.hevc, eac3: p.dolby, ac3: p.dolby });
  const mkv = (c: Parameters<typeof buildDeviceProfile>[0]) => buildDeviceProfile(c).DirectPlayProfiles.find((x) => x.Container === 'mkv');
  it('offers MKV with the codecs that TV has, and none when files are off', () => {
    expect(mkv(lg({ hevc: true, dolby: true }))).toMatchObject({ VideoCodec: 'h264,hevc', AudioCodec: 'aac,mp3,ac3,eac3' });
    expect(mkv(lg({ hevc: false, dolby: false }))).toMatchObject({ VideoCodec: 'h264', AudioCodec: 'aac,mp3' });
    expect(mkv(withoutFiles(lg({ hevc: true, dolby: true })))).toBeUndefined();
  });
  it('a desktop browser gets no MKV', () => expect(mkv(capsFromProbe('chromium', PROBES.chromium))).toBeUndefined());
});

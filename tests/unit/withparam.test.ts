import { describe, expect, it } from 'vitest';
import { withParam } from '../../server/src/catalog/catalog';

describe('withParam', () => {
  it('replaces the audio index Jellyfin put in the URL', () => {
    const u = '/videos/x/master.m3u8?DeviceId=d&AudioStreamIndex=1&SubtitleStreamIndex=-1&audiostreamindex=1';
    const r = withParam(u, 'AudioStreamIndex', 2);
    expect(r).toBe('/videos/x/master.m3u8?DeviceId=d&SubtitleStreamIndex=-1&AudioStreamIndex=2');
  });
  it('adds it when missing', () => expect(withParam('/a.m3u8', 'AudioStreamIndex', 2)).toBe('/a.m3u8?AudioStreamIndex=2'));
});

import { describe, expect, it } from 'vitest';
import { applyPinned, splitChannels, type HostHeaders, type IptvEntry } from '../../server/src/live/iptvorg';

const e = (id: string, url: string, alts?: string[]): IptvEntry => ({ id, name: id, group: 'News', country: 'US', url, quality: 720, ...(alts ? { alts } : {}) });

describe('pinned streams', () => {
  const pin = [{ id: 'CNN.us', url: 'https://p13.usnlive.com/stream/cnn.m3u8', referer: 'https://usnewson.com' }];
  it('adds the pinned url as a candidate and remembers its referer', () => {
    const h: HostHeaders = new Map();
    const out = applyPinned([e('CNN.us', 'https://a/x.m3u8'), e('BBC', 'https://b/y.m3u8')], h, pin);
    expect(out[0]!.alts).toEqual([pin[0]!.url]);
    expect(out[1]!.alts).toBeUndefined();
    expect(h.get('p13.usnlive.com')).toEqual({ referer: 'https://usnewson.com' });
  });
  it('does not duplicate and ignores channels that are not in the pool', () => {
    const h: HostHeaders = new Map();
    const once = applyPinned([e('CNN.us', 'https://a/x.m3u8')], h, pin);
    expect(applyPinned(once, h, pin)[0]!.alts).toEqual([pin[0]!.url]);
    expect(applyPinned([e('X', 'https://c/z.m3u8')], h, pin)).toHaveLength(1);
  });
});

describe('split channels (a feed filed under a channel that is really another one)', () => {
  const fast = 'https://d2sybdl23b9psq.cloudfront.net/v1/master/x/cc-bocx3i7bjz0dg/CNNFAST_GB.m3u8';
  it('CNN keeps its live streams, CNN FAST gets its own entry right after it with the same logo', () => {
    const cnn = { ...e('CNN.us', fast, ['https://p13.usnlive.com/stream/cnn.m3u8', 'https://c/cnn.m3u8']), name: 'CNN', logo: 'https://l/cnn.png' };
    const out = splitChannels([cnn, e('BBC', 'https://b/y.m3u8')]);
    expect(out.map((x) => x.id)).toEqual(['CNN.us', 'CNNFAST.us', 'BBC']);
    expect(out[0]!.url).toBe('https://p13.usnlive.com/stream/cnn.m3u8');
    expect(out[0]!.alts).toEqual(['https://c/cnn.m3u8']);
    expect(out[1]).toMatchObject({ name: 'CNN FAST', url: fast, logo: 'https://l/cnn.png', group: 'News' });
    expect(out[1]!.alts).toBeUndefined();
  });
  it('adds CNN FAST even when the lists no longer carry it, and never twice', () => {
    const once = splitChannels([e('CNN.us', 'https://c/cnn.m3u8')]);
    expect(once.map((x) => x.id)).toEqual(['CNN.us', 'CNNFAST.us']);
    expect(once[1]!.url).toMatch(/CNNFAST_GB\.m3u8$/);
    expect(splitChannels(once)).toEqual(once);
    expect(splitChannels([e('BBC', 'https://b/y.m3u8')]).map((x) => x.id)).toEqual(['BBC']);
  });
});

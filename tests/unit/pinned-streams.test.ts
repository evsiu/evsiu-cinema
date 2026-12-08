import { describe, expect, it } from 'vitest';
import { applyPinned, type HostHeaders, type IptvEntry } from '../../server/src/live/iptvorg';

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

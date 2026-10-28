import { describe, expect, it } from 'vitest';
import { hostOf, selectChannels, withHostHeaders, type HostHeaders } from '../../server/src/iptvorg';
import { rankStreams } from '../../server/src/streamrank';

const cfg = { countries: [], languages: [], excludeCategories: [], maxChannels: 100 };
const ch = (id: string) => ({ id, name: id, country: 'US' });

describe('streams that need a referrer', () => {
  it('are kept when the caller collects host headers, and dropped when it cannot send them', () => {
    const streams = [{ channel: 'a', url: 'https://p13.usnlive.com/stream/cnn.m3u8', referrer: 'https://usnewson.com', user_agent: 'UA' }];
    expect(selectChannels([ch('a')], streams, [], [], cfg)).toHaveLength(0);
    const hh: HostHeaders = new Map();
    const out = selectChannels([ch('a')], streams, [], [], cfg, hh);
    expect(out).toHaveLength(1);
    expect(hh.get('p13.usnlive.com')).toEqual({ ua: 'UA', referer: 'https://usnewson.com' });
  });
  it('a host that wants two different header sets is not guessed at', () => {
    const hh: HostHeaders = new Map();
    const out = selectChannels([ch('a'), ch('b')], [
      { channel: 'a', url: 'https://h.example/a.m3u8', referrer: 'https://one' },
      { channel: 'b', url: 'https://h.example/b.m3u8', referrer: 'https://two' },
    ], [], [], cfg, hh);
    expect(out.map((e) => e.id)).toEqual(['a']);
  });
  it('keeps up to 8 alternatives per channel', () => {
    const streams = Array.from({ length: 12 }, (_, i) => ({ channel: 'a', url: `https://x/${i}.m3u8`, quality: '720p' }));
    const [e] = selectChannels([ch('a')], streams, [], [], cfg);
    expect(e!.alts).toHaveLength(7);
  });
  it('withHostHeaders adds them only for that host', async () => {
    const seen: Record<string, string | null>[] = [];
    const f = withHostHeaders(((u: string, i?: RequestInit) => { seen.push({ ref: new Headers(i?.headers).get('referer'), ua: new Headers(i?.headers).get('user-agent') }); return Promise.resolve(new Response('')); }) as unknown as typeof fetch, () => new Map([['p13.usnlive.com', { referer: 'https://usnewson.com' }]]));
    await f('https://p13.usnlive.com/x.m3u8', { headers: { 'user-agent': 'mine' } });
    await f('https://other.com/x.m3u8');
    expect(seen[0]).toEqual({ ref: 'https://usnewson.com', ua: 'mine' });
    expect(seen[1]!.ref).toBeNull();
    expect(hostOf('https://A.b/c')).toBe('a.b');
  });
});

describe('rank order under a time budget', () => {
  it('measures the priority groups first', async () => {
    const order: string[] = [];
    const f = (async (u: string) => {
      order.push(u);
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    await rankStreams([['https://a/1.m3u8', 'https://a/2.m3u8'], ['https://b/1.m3u8', 'https://b/2.m3u8']], f, { concurrency: 1, first: new Set([1]) });
    expect(order[0]).toBe('https://b/1.m3u8');
  });
});

import { streamScore } from '../../server/src/streamrank';
describe('score', () => {
  it('a playlist that has ended (a recording) ranks below a live one of lower bitrate', () => {
    const base = { ok: true, ratio: 0.2, hevc: false, height: 1080, https: true };
    expect(streamScore({ ...base, kbps: 5000, ended: true })).toBeLessThan(streamScore({ ...base, kbps: 3000 }));
  });
});

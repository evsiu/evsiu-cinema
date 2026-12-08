import { describe, expect, it } from 'vitest';
import { allowedUpstream, b64u, isPrivateHost, relayPath, rewritePlaylist, unb64u } from '../../server/src/live/livehls';

const link = (abs: string, pl: boolean) => relayPath('/api/livehls', 'T', abs, pl ? 'm3u8' : 'seg');

describe('live relay', () => {
  it('round-trips an upstream URL through the link', () => {
    const u = 'https://cdn.example.com/a/b.m3u8?x=1&y=2';
    expect(unb64u(b64u(u))).toBe(u);
    expect(relayPath('/api/livehls', 'T', u)).toMatch(/^\/api\/livehls\/T\/[A-Za-z0-9_-]+\.m3u8$/);
    expect(relayPath('/api/livehls', 'T', 'https://x.test/seg1.ts')).toMatch(/\.ts$/);
  });
  it('rewrites a master playlist, relative and absolute URIs, media and key attributes', () => {
    const src = ['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360', 'low/index.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=2000', 'https://other.test/hi.m3u8', '#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/en.m3u8"'].join('\n');
    const out = rewritePlaylist(src, 'https://cdn.test/live/master.m3u8', link);
    const lines = out.split('\n');
    expect(lines[2]).toMatch(/^\/api\/livehls\/T\/.+\.m3u8$/);
    expect(unb64u(lines[2]!.split('/').pop()!.replace('.m3u8', ''))).toBe('https://cdn.test/live/low/index.m3u8');
    expect(unb64u(lines[4]!.split('/').pop()!.replace('.m3u8', ''))).toBe('https://other.test/hi.m3u8');
    expect(lines[5]).toMatch(/URI="\/api\/livehls\/T\//);
  });
  it('rewrites a media playlist: segments, init map and keys, keeps tags', () => {
    const src = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MAP:URI="init.mp4"', '#EXT-X-KEY:METHOD=AES-128,URI="k.key"', '#EXTINF:6.0,', 'seg1.ts?token=a', '#EXTINF:6.0,', 'seg2.ts'].join('\n');
    const out = rewritePlaylist(src, 'https://cdn.test/live/index.m3u8', link);
    expect(out).toContain('#EXT-X-TARGETDURATION:6');
    expect(out.match(/\/api\/livehls\/T\//g)).toHaveLength(4);
    expect(out).not.toContain('seg1.ts?token');
  });
  it('never relays private or non-http targets', () => {
    for (const h of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.20', '172.16.5.1', '169.254.169.254', 'nas', '[::1]', 'jellyfin.local']) expect(isPrivateHost(h), h).toBe(true);
    expect(isPrivateHost('cdn.example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(allowedUpstream('file:///etc/passwd')).toBeNull();
    expect(allowedUpstream('http://127.0.0.1:8096/x')).toBeNull();
    expect(allowedUpstream('https://user:pw@cdn.test/x.m3u8')).toBeNull();
    expect(allowedUpstream('https://cdn.test/x.m3u8')?.hostname).toBe('cdn.test');
  });
});

import { SegmentCache, segmentUrls } from '../../server/src/live/livehls';

describe('segment cache', () => {
  it('serves a prefetched segment without a second fetch, and joins an in-flight one', async () => {
    let calls = 0;
    const c = new SegmentCache(async (u) => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { buf: Buffer.from(u), type: 'video/mp2t' };
    });
    c.prefetch('https://x.test/a.ts');
    c.prefetch('https://x.test/a.ts');
    expect((await c.get('https://x.test/a.ts'))?.buf.toString()).toBe('https://x.test/a.ts');
    expect((await c.get('https://x.test/a.ts'))?.type).toBe('video/mp2t');
    expect(calls).toBe(1);
    expect(await c.get('https://x.test/never.ts')).toBeNull();
  });
  it('expires old entries', async () => {
    let t = 0;
    const c = new SegmentCache(async () => ({ buf: Buffer.alloc(10), type: 't' }), 1e6, 1000, () => t);
    c.prefetch('https://x.test/a.ts');
    await c.get('https://x.test/a.ts');
    t = 5000;
    c.prefetch('https://x.test/b.ts');
    await c.get('https://x.test/b.ts');
    expect(c.size()).toBe(1);
  });
  it('lists media segments of a media playlist but nothing for a master', () => {
    expect(segmentUrls('#EXTM3U\n#EXTINF:2,\ns1.ts\n#EXTINF:2,\ns2.ts', 'https://x.test/p/i.m3u8')).toEqual(['https://x.test/p/s1.ts', 'https://x.test/p/s2.ts']);
    expect(segmentUrls('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8', 'https://x.test/m.m3u8')).toEqual([]);
  });
});

describe('relay never reaches the home network through another spelling', () => {
  it('IPv4-mapped IPv6 and carrier-grade NAT (Tailscale) are private', () => {
    for (const u of ['http://[::ffff:127.0.0.1]/x', 'http://[::ffff:c0a8:101]/', 'http://100.100.1.2/', 'http://[::ffff:10.0.0.1]/']) expect(allowedUpstream(u)).toBeNull();
    expect(allowedUpstream('http://[::ffff:8.8.8.8]/')).not.toBeNull();
    expect(allowedUpstream('http://100.128.0.1/')).not.toBeNull();
  });
});

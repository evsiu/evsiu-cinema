import { describe, expect, it } from 'vitest';
import { allowedUpstream, b64u, isPrivateHost, relayPath, rewritePlaylist, unb64u } from '../../server/src/livehls';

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
    for (const h of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.12.90', '172.16.5.1', '169.254.169.254', 'nas', '[::1]', 'jellyfin.local']) expect(isPrivateHost(h), h).toBe(true);
    expect(isPrivateHost('cdn.example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(allowedUpstream('file:///etc/passwd')).toBeNull();
    expect(allowedUpstream('http://127.0.0.1:8096/x')).toBeNull();
    expect(allowedUpstream('https://user:pw@cdn.test/x.m3u8')).toBeNull();
    expect(allowedUpstream('https://cdn.test/x.m3u8')?.hostname).toBe('cdn.test');
  });
});

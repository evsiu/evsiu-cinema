import { describe, expect, it } from 'vitest';
import { IptvOrg } from '../../server/src/live/iptvorg';

describe('channel logos are served from our own cache', () => {
  it('rewrites logos (vector ones too: rendered to PNG when cached), fetches each logo once and negative-caches refusals', async () => {
    let logoHits = 0;
    const data: Record<string, unknown> = {
      channels: [{ id: 'a', name: 'A', country: 'US', categories: ['news'] }, { id: 'b', name: 'B', country: 'US', categories: ['news'] }, { id: 'c', name: 'C', country: 'US', categories: ['news'] }],
      streams: [{ channel: 'a', url: 'https://x/a.m3u8' }, { channel: 'b', url: 'https://x/b.m3u8' }, { channel: 'c', url: 'https://x/c.m3u8' }],
      feeds: [],
      logos: [{ channel: 'a', url: 'https://img.test/a.png', in_use: true }, { channel: 'b', url: 'https://img.test/b.svg', in_use: true }, { channel: 'c', url: 'https://img.test/c.png', in_use: true }],
    };
    const f = (async (u: string) => {
      const n = /api\/(\w+)\.json/.exec(u)?.[1];
      if (n) return new Response(JSON.stringify(data[n]));
      if (u.startsWith('https://img.test/c.png')) { logoHits++; return new Response('', { status: 429 }); }
      if (u.startsWith('https://img.test/')) { logoHits++; return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }); }
      return new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, `/tmp/iptv-logo-${process.pid}-${Date.now()}`, 'k', f);
    await org.refresh();
    const m3u = org.playlist();
    expect(m3u).not.toContain('img.test');
    const ids = [...m3u.matchAll(/tvg-logo="http:\/\/c:1\/iptv\/logo\/([0-9a-f]{16})\?k=/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(3); // a, b (SVG: rendered on first fetch) and c
    const a = await org.logo(ids[0]!);
    expect(a?.type).toBe('image/png');
    await org.logo(ids[0]!);
    expect(logoHits).toBe(1);
    expect(await org.logo(ids[2]!)).toBeNull();
    expect(await org.logo(ids[2]!)).toBeNull();
    expect(logoHits).toBe(2); // refused once, then not asked again for an hour
    expect(await org.logo('../etc/passwd')).toBeNull();
  });
});

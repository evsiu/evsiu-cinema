import { describe, expect, it } from 'vitest';
import { IptvOrg, selectChannels } from '../../server/src/live/iptvorg';

const cfg = { countries: ['US'], languages: [] as string[], excludeCategories: [] as string[], maxChannels: 50 };

describe('a channel whose best stream is dead falls back to its other streams', () => {
  it('selectChannels keeps up to four streams per channel, best first', () => {
    const e = selectChannels(
      [{ id: 'fox', name: 'Fox News Channel', country: 'US', categories: ['news'] }],
      [
        { channel: 'fox', url: 'https://dead/1080.m3u8', quality: '1080p' },
        { channel: 'fox', url: 'http://ok/720.m3u8', quality: '720p' },
        { channel: 'fox', url: 'https://ok2/144.m3u8', quality: '144p' },
      ],
      [], [], cfg,
    );
    expect(e).toHaveLength(1);
    expect(e[0]!.url).toBe('https://dead/1080.m3u8');
    expect(e[0]!.alts).toEqual(['http://ok/720.m3u8', 'https://ok2/144.m3u8']);
  });
  it('refresh publishes the first stream that answers', async () => {
    const data: Record<string, unknown> = {
      channels: [{ id: 'fox', name: 'Fox News Channel', country: 'US', categories: ['news'] }],
      streams: [{ channel: 'fox', url: 'https://dead/1080.m3u8', quality: '1080p' }, { channel: 'fox', url: 'https://ok/720.m3u8', quality: '720p' }],
      feeds: [], logos: [],
    };
    const f = (async (u: string) => {
      const n = /api\/(\w+)\.json/.exec(u)?.[1];
      if (n) return new Response(JSON.stringify(data[n]));
      return u.includes('dead') ? new Response('', { status: 403 }) : new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, `/tmp/iptv-fb-${process.pid}-${Date.now()}`, 'k', f);
    await org.refresh();
    expect(org.playlist()).toContain('https://ok/720.m3u8');
    expect(org.playlist()).not.toContain('dead');
  });
});

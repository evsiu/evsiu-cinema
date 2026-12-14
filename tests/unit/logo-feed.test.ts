import { describe, expect, it } from 'vitest';
import { isUhdFeed, logosForStream, selectChannels } from '../../server/src/live/iptvorg';

const cfg = { countries: ['US'], languages: [] as string[], excludeCategories: [] as string[], maxChannels: 50 };
// iptv-org's real rows for ESPN.us on 14 Dec 2026: the UHD feed's "ESPN 4K" logo is the largest file
const LOGOS = [
  { channel: 'ESPN.us', feed: 'HD', width: 599, height: 92, format: 'PNG', url: 'https://imgx.fubo.tv/station_logos/espn-hd_c.png' },
  { channel: 'ESPN.us', feed: null, width: 960, height: 238, format: 'PNG', url: 'https://upload.wikimedia.org/ESPN_wordmark.png' },
  { channel: 'ESPN.us', feed: 'UHD', width: 2155, height: 348, format: 'PNG', url: 'https://images.fubo.tv/espn4k_color_1440x1440.png' },
];
const FEEDS = [
  { channel: 'ESPN.us', id: 'HD', is_main: false, format: '1080i' },
  { channel: 'ESPN.us', id: 'SD', is_main: true, format: '480i' },
  { channel: 'ESPN.us', id: 'UHD', is_main: false, alt_names: ['4K'], format: '2160p' },
];
const ESPN = [{ id: 'ESPN.us', name: 'ESPN', country: 'US', categories: ['sports'] }];

describe('a channel logo never promises 4K the stream does not carry', () => {
  it('knows a 4K feed by its format or its names', () => {
    expect(isUhdFeed({ id: 'UHD', format: '2160p' })).toBe(true);
    expect(isUhdFeed({ id: 'X', alt_names: ['4K'] })).toBe(true);
    expect(isUhdFeed({ id: '4K' })).toBe(true);
    expect(isUhdFeed({ id: 'HD', format: '1080i' })).toBe(false);
    expect(isUhdFeed(undefined)).toBe(false);
  });
  it('an HD stream of ESPN gets the ESPN logo, not the ESPN 4K one', () => {
    const [e] = selectChannels(ESPN as never, [{ channel: 'ESPN.us', feed: 'HD', url: 'http://x/ESPN-HD/index.m3u8' }], FEEDS, LOGOS, cfg);
    expect(e!.logo).toBe('https://upload.wikimedia.org/ESPN_wordmark.png');
  });
  it('a stream with no feed label gets the same', () => {
    const [e] = selectChannels(ESPN as never, [{ channel: 'ESPN.us', url: 'http://x/espn.m3u8' }], FEEDS, LOGOS, cfg);
    expect(e!.logo).not.toContain('4k');
  });
  it('the 4K feed itself keeps its 4K logo', () => {
    const [e] = selectChannels(ESPN as never, [{ channel: 'ESPN.us', feed: 'UHD', url: 'https://x/espn-uhd.m3u8' }], FEEDS, LOGOS, cfg);
    expect(e!.logo).toBe('https://images.fubo.tv/espn4k_color_1440x1440.png');
  });
  it('a 4K feed named only in logos.json (no feeds row) is still left out', () => {
    const rows = logosForStream([{ channel: 'A.us', feed: '4K', url: 'u1' }, { channel: 'A.us', url: 'u2' }], new Map(), null);
    expect(rows.map((r) => r.url)).toEqual(['u2']);
  });
});

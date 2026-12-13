import { describe, expect, it } from 'vitest';
import { iptvConfigFromEnv, limitChannels, mergeExtra, parseM3u, type IptvEntry } from '../../server/src/live/iptvorg';

const e = (name: string, o: Partial<IptvEntry> = {}): IptvEntry => ({ id: name, name, group: 'News', country: 'US', url: `https://x/${name}.m3u8`, quality: 720, ...o });

describe('round 23 · more live channels', () => {
  it('parses a Free-TV style playlist and skips channels that need headers', () => {
    const t = `#EXTM3U x-tvg-url="a"\n#EXTINF:-1 tvg-id="A.us" tvg-country="US" group-title="USA",Alpha Ⓢ\nhttps://a/1.m3u8\n#EXTINF:-1 tvg-id="B.us" tvg-country="US" group-title="USA",Beta\n#EXTVLCOPT:http-referrer=https://z\nhttps://b/2.m3u8\n#EXTINF:-1 tvg-country="US",Gamma\nhttp://127.0.0.1/x.m3u8\n`;
    const p = parseM3u(t);
    expect(p.map((x) => x.name)).toEqual(['Alpha']);
    expect(p[0]!.id).toBe('A.us');
  });
  it('merges extras: country filter and dedupe by name', () => {
    const base = [e('CNN HD')];
    const out = mergeExtra(base, [
      { id: 'c', name: 'CNN', group: 'USA', country: 'US', url: 'https://c' },
      { id: 'd', name: 'Deutsche', group: 'Germany', country: 'DE', url: 'https://d' },
      { id: 'n', name: 'NewsNation', group: 'USA', country: 'US', url: 'https://n' },
    ], { countries: ['US'] });
    expect(out.map((x) => x.name)).toEqual(['CNN HD', 'NewsNation']);
  });
  it('the limit never cuts priority channels', () => {
    const many = Array.from({ length: 30 }, (_, i) => e(`Filler ${i}`));
    const out = limitChannels([...many, e('ESPN2'), e('CNN')], 5);
    expect(out.length).toBe(5);
    expect(out.map((x) => x.name)).toEqual(expect.arrayContaining(['ESPN2', 'CNN']));
  });
  it('config: Free-TV and US guides on by default, switchable off', () => {
    const c = iptvConfigFromEnv({ IPTV_ORG: 'on' }, 3000);
    expect(c.extraPlaylists[0]).toMatch(/Free-TV/);
    expect(c.epgUrls.length).toBeGreaterThan(0);
    const d = iptvConfigFromEnv({ IPTV_ORG: 'on', IPTV_FREETV: 'off', IPTV_EPG: 'off' }, 3000);
    expect(d.extraPlaylists).toEqual([]);
    expect(d.epgUrls).toEqual([]);
    expect(iptvConfigFromEnv({ IPTV_ORG: 'on', IPTV_EPG_URL: 'https://g/a.xml, https://g/b.xml' }, 3000).epgUrls).toEqual(['https://g/a.xml', 'https://g/b.xml']);
  });
  it('config: re-streams are ESPN-only unless IPTV_RESTREAMS=all (a friend\'s install never gets them by default)', () => {
    expect(iptvConfigFromEnv({ IPTV_ORG: 'on' }, 3000).restreams).toBe('espn');
    expect(iptvConfigFromEnv({ IPTV_ORG: 'on', IPTV_RESTREAMS: 'yes' }, 3000).restreams).toBe('espn');
    expect(iptvConfigFromEnv({ IPTV_ORG: 'on', IPTV_RESTREAMS: 'ALL' }, 3000).restreams).toBe('all');
  });
});

describe('playlist names', () => {
  it('a line with no attributes takes the text after the first comma, not the whole line', () => {
    expect(parseM3u('#EXTM3U\n#EXTINF:-1,Plain News\nhttps://cdn.test/a.m3u8\n')[0]?.name).toBe('Plain News');
  });
});

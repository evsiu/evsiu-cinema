import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { networkFit } from '../../shared/networks';
import { favKey } from '../../shared/channel-health';
import { GuideMerger } from '../../server/src/live/epgmap';
import { IptvOrg } from '../../server/src/live/iptvorg';
import { eastFirst, otherCoast, starsToMove, wrongGuide } from '../../server/src/live/truenames';

// the real addresses of 26 Dec 2026
const T = 'https://turnerlive.warnermediacdn.com/hls/live';
const WEST = `${T}/2023170/tntwest/slate/VIDEO_0_3564000.m3u8`;
const EAST = `${T}/2023168/tnteast/slate/VIDEO_0_3564000.m3u8`;
const EAST2 = `${T}/2023168/tnteast/slate/VIDEO_2_1964000.m3u8`;
const OTHER = 'https://a.example/tnt/index.m3u8';

describe('East before West', () => {
  it('puts the East feeds first and leaves everything else in its place', () => {
    expect(eastFirst([WEST, EAST, OTHER, EAST2])).toEqual([EAST, EAST2, OTHER, WEST]);
    expect(eastFirst([OTHER, WEST])).toEqual([OTHER, WEST]);
    expect(eastFirst(['https://x.example/midwest/a.m3u8', OTHER])).toEqual(['https://x.example/midwest/a.m3u8', OTHER]);
  });
  it('an East feed that does not work stays behind', () => {
    expect(eastFirst([WEST, EAST], (u) => u !== EAST)).toEqual([WEST, EAST]);
  });
  it('knows the twins', () => {
    expect(otherCoast(EAST, WEST)).toBe(true);
    expect(otherCoast(EAST, EAST2)).toBe(false);
    expect(otherCoast(EAST, `${T}/2023174/tbswest/slate/VIDEO_0_3564000.m3u8`)).toBe(false);
  });
});

describe('the leagues’ free channels', () => {
  const now = Date.UTC(2026, 11, 27, 1, 0, 0);
  const prog = (ch: string, title: string) => `<programme start="20261227010000 +0000" stop="20261227033000 +0000" channel="${ch}"><title>${title}</title></programme>`;
  const xml = `<tv><channel id="NBA.TV.HD.us2"><display-name>NBA TV HD</display-name></channel><channel id="NFL.Network.HD.us2"><display-name>NFL Network HD</display-name></channel>
<channel id="US3600003R7"><display-name>The NBA Channel</display-name></channel>${prog('NBA.TV.HD.us2', 'Live: NBA Basketball')}${prog('NFL.Network.HD.us2', 'Live: NFL Football')}${prog('US3600003R7', 'Classic Games')}</tv>`;
  const guide = (refs: { id: string; name: string; restream?: boolean }[]) => {
    const g = new GuideMerger(refs.map((r) => ({ id: r.id, name: r.name, not: wrongGuide(r.name, !!r.restream) })), now);
    g.add(xml);
    return g.finish().xml;
  };
  it('never take the paid channel’s schedule, and take their own', () => {
    const x = guide([{ id: 'NBATV.us', name: 'NBA TV' }, { id: 'pluto.the-nba-channel', name: 'The NBA Channel' }, { id: 'NFLChannel.us', name: 'NFL Channel' }]);
    expect(x).not.toContain('Live:');
    expect(x.match(/Classic Games/g)).toHaveLength(2);
  });
  it('a stream of the paid channel keeps the paid schedule', () => {
    expect(guide([{ id: 'NFLNetwork.us', name: 'NFL Network', restream: true }])).toContain('Live: NFL Football');
  });
  it('a game on NBA TV does not open the free channel; an antenna’s own channel still counts', () => {
    expect(networkFit('NBA TV', { name: 'NBA TV', source: 'streaming' })).toBeUndefined();
    expect(networkFit('NHL Net', { name: 'NHL Network', source: 'streaming' })).toBeUndefined();
    expect(networkFit('NBA TV', { name: 'NBA TV', source: 'antenna' })).toBe(0);
    expect(networkFit('NFL Net', { name: 'NFL Network', source: 'streaming' })).toBe(0);
  });
});

describe('local news under a network’s name', () => {
  it('a star follows the channel once the old name is gone; an antenna’s own FOX keeps its star', () => {
    const mine = new Map([['fox', 'Fox'], ['cnn', 'CNN']]);
    expect(starsToMove(mine, new Set(['cnn', 'foxlocalnews']), favKey)).toEqual([{ from: 'fox', to: 'foxlocalnews', name: 'FOX local news' }]);
    expect(starsToMove(mine, new Set(['fox', 'foxlocalnews']), favKey)).toEqual([]);
    expect(starsToMove(mine, new Set(['cnn', 'fox']), favKey)).toEqual([]);
  });
  it('a game on FOX no longer opens it', () => {
    for (const n of ['ABC', 'CBS', 'FOX', 'NBC']) expect(networkFit(n, { name: `${n} local news`, source: 'streaming' }), n).toBeUndefined();
  });
});

describe('the whole sweep', () => {
  it('names, orders and lists them right, and keeps a starred channel once', async () => {
    const seg = new Uint8Array(400_000);
    const data: Record<string, unknown> = {
      channels: [{ id: 'Fox.us', name: 'Fox', country: 'US', categories: ['general'] }, { id: 'TNT.us', name: 'TNT', country: 'US', categories: ['general'] }],
      streams: [{ channel: 'Fox.us', url: 'https://fox.example/ksaz.m3u8' }, { channel: 'TNT.us', url: WEST }, { channel: 'TNT.us', url: EAST }],
      feeds: [], logos: [],
    };
    const f = (async (u: string) => {
      const n = /api\/(\w+)\.json/.exec(String(u))?.[1];
      if (n) return new Response(JSON.stringify(data[n]));
      if (String(u).endsWith('.ts')) return new Response(seg);
      if (!String(u).endsWith('.m3u8')) return new Response('', { status: 404 });
      return new Response(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n${Array.from({ length: 6 }, (_, i) => `#EXTINF:6,\ns${i}.ts`).join('\n')}\n`);
    }) as unknown as typeof fetch;
    const org = new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, mkdtempSync(join(tmpdir(), 'truenames-')), 'k', f);
    org.starred = (n) => ['fox', 'foxlocalnews'].includes(favKey(n));
    (org as unknown as { m3u: string }).m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="Fox.us" tvg-name="Fox" group-title="General",Fox\nhttps://fox.example/ksaz.m3u8\n';
    await org.refresh();
    expect(org.status().error).toBeUndefined();
    expect(org.channelStreams().map((c) => c.name).sort()).toEqual(['FOX local news', 'TNT']);
    expect(org.urlFor('TNT')).toBe(EAST);
    expect(org.altsFor('TNT')).toEqual([WEST]);
    // the channel check saw East on its break card and West playing: East still leads, West stays a fallback
    org.preferUrl = () => WEST;
    expect(org.urlFor('TNT')).toBe(EAST);
    expect(org.altsFor('TNT')).toEqual([WEST]);
  });
});

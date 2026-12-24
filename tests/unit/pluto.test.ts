import { describe, expect, it } from 'vitest';
import { fetchXumo, isPlutoSelf, mergePluto, mergeRows, samsungRows, plutoFetch, plutoGroup, plutoIdOf, PlutoSession, plutoSkip, plutoUrl, plutoXmltv, xumoXmltv, type PlutoChannel } from '../../server/src/live/pluto';
import { allowedUpstream, allowPlutoSelf } from '../../server/src/live/livehls';
import { dropRestreams, isRestream, rebroadcastHosts, setRebroadcastHosts, type IptvEntry } from '../../server/src/live/iptvorg';

const ID = '5d4af2ffa9506ab29cf38c38';
const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`;

function bootFetch(calls: string[], status = () => 200) {
  let n = 0;
  return (async (input: unknown) => {
    const u = String(input);
    calls.push(u);
    if (u.startsWith('https://boot.pluto.tv/')) { n++; return new Response(JSON.stringify({ sessionToken: jwt(Math.floor(Date.now() / 1000) + 86_400) + n, stitcherParams: 'appName=web&deviceId=d', refreshInSec: 28_800, servers: { stitcher: 'https://stitch.example/' } }), { status: 200 }); }
    return new Response('#EXTM3U\n', { status: status() });
  }) as typeof fetch;
}

describe('Pluto TV source', () => {
  it('our address carries the channel id and nothing else', () => {
    const u = plutoUrl('http://evsiu-cinema:3000', ID, 'k1');
    expect(u).toBe(`http://evsiu-cinema:3000/iptv/pluto/${ID}.m3u8?k=k1`);
    expect(plutoIdOf(u)).toBe(ID);
    expect(plutoIdOf('https://example.com/iptv/pluto/xyz.m3u8')).toBeUndefined();
  });

  it('mints one session and builds stitcher addresses with its token', async () => {
    const calls: string[] = [];
    const s = new PlutoSession(bootFetch(calls));
    const a = await s.stitchUrl(ID);
    const b = await s.stitchUrl('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(calls.filter((c) => c.includes('boot.pluto.tv'))).toHaveLength(1);
    expect(a).toMatch(new RegExp(`^https://stitch\\.example/v2/stitch/hls/channel/${ID}/master\\.m3u8\\?appName=web&deviceId=d&jwt=`));
    expect(a).toContain('masterJWTPassthrough=true');
    expect(b).toContain('/channel/aaaaaaaaaaaaaaaaaaaaaaaa/');
  });

  it('refreshes the token after refreshInSec', async () => {
    const calls: string[] = [];
    let t = Date.now();
    const s = new PlutoSession(bootFetch(calls), undefined, () => t);
    await s.stitchUrl(ID);
    t += 9 * 3600_000;
    await s.stitchUrl(ID);
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => c.includes('boot.pluto.tv')).length).toBe(2);
  });

  it('the fetch swaps only our own Pluto address, and re-mints once on 403', async () => {
    const calls: string[] = [];
    let first = true;
    const base = bootFetch(calls, () => (first ? ((first = false), 403) : 200));
    const s = new PlutoSession(base);
    const f = plutoFetch(base, () => ({ session: s, selfHost: 'evsiu-cinema:3000' }));
    const r = await f(plutoUrl('http://evsiu-cinema:3000', ID, 'k'));
    expect(r.status).toBe(200);
    expect(calls.filter((c) => c.includes('boot.pluto.tv'))).toHaveLength(2);
    expect(calls.some((c) => c.includes('evsiu-cinema:3000'))).toBe(false);
    await f('https://other.example/iptv/pluto/' + ID + '.m3u8');
    expect(calls.at(-1)).toBe('https://other.example/iptv/pluto/' + ID + '.m3u8');
    const off = plutoFetch(base, () => undefined);
    await off(plutoUrl('http://evsiu-cinema:3000', ID, 'k'));
    expect(calls.at(-1)).toContain('evsiu-cinema:3000');
  });

  it('the relay accepts our Pluto address and no other private one', () => {
    const u = plutoUrl('http://evsiu-cinema:3000', ID, 'k');
    allowPlutoSelf(undefined);
    expect(allowedUpstream(u)).toBeNull();
    allowPlutoSelf('evsiu-cinema:3000');
    expect(allowedUpstream(u)).not.toBeNull();
    expect(allowedUpstream('http://evsiu-cinema:3000/iptv/playlist.m3u')).toBeNull();
    expect(allowedUpstream('http://192.168.1.2/iptv/pluto/' + ID + '.m3u8')).toBeNull();
    expect(isPlutoSelf(new URL(u), 'evsiu-cinema:3000')).toBe(true);
    allowPlutoSelf(undefined);
  });

  it('groups, skips shopping and test feeds', () => {
    expect(plutoGroup('News + Opinion')).toBe('News');
    expect(plutoGroup('Sci-Fi')).toBe('Series');
    expect(plutoGroup('Home + Food')).toBe('Lifestyle');
    expect(plutoGroup('Anime')).toBe('Animation');
    expect(plutoGroup('Westerns')).toBe('Classic');
    expect(plutoSkip({ name: 'QVC2', category: 'Daytime + Game Shows' })).toBe(true);
    expect(plutoSkip({ name: 'Heartland VIDAA TEST', category: 'Drama' })).toBe(true);
    expect(plutoSkip({ name: 'P+ VLL', category: 'test test test' })).toBe(true);
    expect(plutoSkip({ name: 'Family Feud', category: 'Daytime + Game Shows' })).toBe(false);
  });

  it('adds new channels and joins existing ones as another stream', () => {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const pool: IptvEntry[] = [{ id: 'SkyNews.uk', name: 'Sky News', group: 'News', country: 'GB', url: 'https://sky.example/m.m3u8', quality: 1080 }];
    const chans: PlutoChannel[] = [
      { _id: 'a'.repeat(24), name: 'Sky News', category: 'News + Opinion' },
      { _id: 'b'.repeat(24), name: 'BBC Earth', slug: 'bbc-earth', category: 'Animals + Nature', colorLogoPNG: { path: 'https://img/bbc.png' } },
      { _id: 'c'.repeat(24), name: 'QVC', category: 'Shopping' },
    ];
    const m = mergePluto(pool, chans, (id) => `http://self/iptv/pluto/${id}.m3u8`, norm, (r) => r as IptvEntry);
    expect(m.added).toBe(1);
    expect(m.joined).toBe(1);
    expect(m.pool[0]!.alts).toEqual([`http://self/iptv/pluto/${'a'.repeat(24)}.m3u8`]);
    expect(m.pool[1]).toMatchObject({ id: 'pluto.bbc-earth', name: 'BBC Earth', group: 'Documentary', country: 'US', quality: 720, logo: 'https://img/bbc.png' });
    expect(mergePluto(m.pool, chans, (id) => `http://self/iptv/pluto/${id}.m3u8`, norm, (r) => r as IptvEntry).joined).toBe(0);
  });

  it('turns the schedule into XMLTV', () => {
    const xml = plutoXmltv([{ _id: 'b'.repeat(24), name: 'Top Gear & Co', category: 'Reality', timelines: [{ start: '2026-12-12T18:00:00.000Z', stop: '2026-12-12T19:00:00.000Z', title: 'Top Gear', episode: { name: 'Season 4 <1>', description: 'Cars & more' } }] }]);
    expect(xml).toContain('<display-name>Top Gear &amp; Co</display-name>');
    expect(xml).toContain('start="20261212180000 +0000" stop="20261212190000 +0000"');
    expect(xml).toContain('<sub-title>Season 4 &lt;1&gt;</sub-title>');
    expect(xml).toContain('<desc>Cars &amp; more</desc>');
  });
});

describe('re-streams', () => {
  const e = (name: string, url: string, alts?: string[]): IptvEntry => ({ id: name, name, group: 'G', country: 'US', url, quality: 720, alts });
  it('knows bare IPs and re-stream sites, not our Pluto address or real CDNs', () => {
    expect(isRestream('http://23.237.104.106:8080/USA_ESPN/index.m3u8')).toBe(true);
    expect(isRestream('https://cdnbarinas.tvzamora.com/x.m3u8')).toBe(true);
    expect(isRestream('https://tvsen6.aynaott.com/x.m3u8')).toBe(true);
    expect(isRestream('https://d2sybdl23b9psq.cloudfront.net/x.m3u8')).toBe(false);
    expect(isRestream(`http://192.168.1.5:3000/iptv/pluto/${ID}.m3u8?k=1`)).toBe(false);
  });
  it('ESPN needs the VPN also when a re-broadcaster with a real host name carries it (24 Dec 2026: edge02.cdn.omxx.net hid its VPN mark)', () => {
    for (const u of ['http://23.237.104.27:8080/USA_ESPN1/index.m3u8', 'http://85.237.89.160:9590/usa-s/ESPN-HD/index.m3u8', 'http://edge02.cdn.omxx.net/live/en/us/unit/espn/index.m3u8', 'http://212.5.144.156:8080/espn/index.m3u8']) expect(isRestream(u)).toBe(true);
    expect(isRestream('https://d3b6q2ou5kp8ke.cloudfront.net/ESPNTheOcho.m3u8')).toBe(false); // ESPN's own free channel
  });
  it('a new re-broadcaster gives itself away: pay channels of three rival companies on one host', () => {
    const on = (host: string, ids: string[]) => ids.map((channel) => ({ channel, url: `https://${host}/${channel}/index.m3u8` }));
    const found = rebroadcastHosts([
      ...on('new.pirate.example', ['ESPN.us', 'HBOLatinAmerica.us', 'NFLNetwork.us', 'Local.us']),
      ...on('jmp2.uk', ['ComedyCentral.us', 'BET.us', 'TennisChannel.us']),
      ...on('turnerlive.warnermediacdn.com', ['CNN.us', 'TNT.us', 'TBS.us', 'CartoonNetwork.us']),
      ...on('content.uplynk.com', ['ABC.us', 'CBS.us', 'Fox.us', 'NBC.us']),
      ...on('ocho.example', ['ESPN8TheOcho.us', 'HBO.us', 'MTV.us']),
      { channel: 'ESPN.us', url: 'not a url' }, { channel: null, url: 'https://x.example/a' },
    ]);
    expect([...found]).toEqual(['new.pirate.example']);
    try {
      setRebroadcastHosts(found);
      expect(isRestream('https://new.pirate.example/ESPN.us/index.m3u8')).toBe(true);
      expect(isRestream('https://jmp2.uk/ComedyCentral.us/index.m3u8')).toBe(false);
    } finally { setRebroadcastHosts([]); }
    expect(isRestream('https://new.pirate.example/ESPN.us/index.m3u8')).toBe(false);
  });
  it('drops re-streams except ESPN and the pinned feeds; a channel keeps its official streams', () => {
    const pool = [
      e('ESPN', 'http://85.237.89.160/espn.m3u8'),
      e('Food Network', 'http://23.237.104.106/food.m3u8'),
      e('History', 'http://212.5.144.156/h.m3u8', ['https://official.example/h.m3u8']),
      e('CNN', 'https://p13.usnlive.com/stream/cnn.m3u8'),
    ];
    const r = dropRestreams(pool, /^espn/i, [{ id: 'CNN.us', url: 'https://p13.usnlive.com/stream/cnn.m3u8' }]);
    expect(r.pool.map((x) => x.name)).toEqual(['ESPN', 'History', 'CNN']);
    expect(r.pool[1]).toMatchObject({ url: 'https://official.example/h.m3u8', alts: undefined });
    expect(r.channels).toBe(1);
    expect(r.dropped).toBe(2);
  });
});

describe('Samsung TV Plus source', () => {
  it('lists the region through jmp2.uk, without DRM or shopping channels', () => {
    const rows = samsungRows({ regions: { us: { channels: {
      USBA370000104: { name: 'CBS News 24/7', group: 'News & Opinion', logo: 'https://l/cbs.png' },
      USAJ3200004GM: { name: 'Locked One', group: 'Movies', license_url: 'https://lic' },
      US3300016JS: { name: 'Amazon Live', group: 'Home & Food' },
      USBD1100008LS: { name: 'Ocean Vibes', group: 'Ambiance' },
    } } } });
    expect(rows).toEqual([
      { id: 'stvp.USBA370000104', name: 'CBS News 24/7', group: 'News', country: 'US', url: 'https://jmp2.uk/stvp-USBA370000104', quality: 720, logo: 'https://l/cbs.png' },
      { id: 'stvp.USBD1100008LS', name: 'Ocean Vibes', group: 'Relax', country: 'US', url: 'https://jmp2.uk/stvp-USBD1100008LS', quality: 720, logo: undefined },
    ]);
    expect(samsungRows({})).toEqual([]);
  });
  it('merges by name: new joins, known gains a candidate stream once', () => {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const pool: { name: string; url: string; alts?: string[] }[] = [{ name: 'CBS News 24/7', url: 'https://cbs/a.m3u8' }];
    const rows: typeof pool = [{ name: 'CBS News 24-7', url: 'https://jmp2.uk/stvp-1' }, { name: 'Ocean Vibes', url: 'https://jmp2.uk/stvp-2' }];
    const m = mergeRows(pool, rows, norm);
    expect(m).toMatchObject({ added: 1, joined: 1 });
    expect(m.pool[0]!.alts).toEqual(['https://jmp2.uk/stvp-1']);
    expect(mergeRows(m.pool, rows, norm).joined).toBe(0);
  });
});

describe('Xumo source', () => {
  it('reads each channel\'s stream from what it airs, skipping DRM, faith and shopping channels and failures', async () => {
    const list = { channel: { item: [
      { guid: { value: '99951158' }, title: 'ION', genre: [{ value: 'Action & Drama' }] },
      { guid: { value: '1' }, title: 'Movies Page - DRM', genre: [{ value: 'Movies' }] },
      { guid: { value: '2' }, title: 'Joel Osteen Network', genre: [{ value: 'Faith & Family' }] },
      { guid: { value: '3' }, title: 'QVC', genre: [{ value: 'Travel & Lifestyle' }] },
      { guid: { value: '4' }, title: 'Broken', genre: [{ value: 'News' }] },
    ] } };
    const f = (async (u: string) => {
      const url = String(u);
      if (url.includes('/channels/list/')) return new Response(JSON.stringify(list));
      if (url.includes('/channel/99951158/broadcast')) return new Response(JSON.stringify({ assets: [{ id: 'XA' }] }));
      if (url.includes('/channel/4/broadcast')) return new Response('nope', { status: 500 });
      if (url.includes('/asset/XA.json')) return new Response(JSON.stringify({ providers: [{ sources: [{ uri: 'https://x.cloudfront.net/10001/99951158/hls/playlist.m3u8', produces: 'application/x-mpegURL' }] }] }));
      throw new Error('unexpected ' + url);
    }) as unknown as typeof fetch;
    const rows = await fetchXumo(f, Date.UTC(2026, 11, 12, 18));
    expect(rows).toEqual([{ id: 'xumo.99951158', name: 'ION', group: 'Series', country: 'US', url: 'https://x.cloudfront.net/10001/99951158/hls/playlist.m3u8', quality: 1080, logo: 'https://image.xumo.com/v1/channels/channel/99951158/248x140.png?type=color_onBlack' }]);
  });

  it('Xumo guide: today\'s four blocks and tomorrow\'s first, every page, titles from the assets map, past and far-future shows left out', async () => {
    const now = Date.UTC(2026, 11, 13, 4);
    const asked: string[] = [];
    const f = (async (u: string) => {
      asked.push(u);
      if (u.includes('/channels/list/')) return Response.json({ channel: { item: [{ title: 'ION ', guid: { value: '99951158' } }, { title: 'Other', guid: { value: '7' } }] } });
      const off = Number(/offset=(\d+)/.exec(u)![1]);
      if (u.includes('/20261213/0.json') && off === 0) {
        return Response.json({ totalChannels: 60, channels: [{ channelId: 99951158, schedule: [
          { assetId: 'A', start: '2026-12-13T01:00:00+0000', end: '2026-12-13T02:00:00+0000' },
          { assetId: 'B', start: '2026-12-13T03:30:00+0000', end: '2026-12-13T05:00:00+0000' },
          { assetId: 'C', start: '2026-12-15T03:30:00+0000', end: '2026-12-15T05:00:00+0000' },
        ] }], assets: { A: { title: 'Old' }, B: { title: 'Chicago P.D.', episodeTitle: 'Pilot', descriptions: { medium: 'A cop & a case.' } }, C: { title: 'Later' } } });
      }
      if (u.includes('/20261213/0.json') && off === 50) return Response.json({ channels: [{ channelId: 7, schedule: [{ assetId: 'D', start: '2026-12-13T04:00:00+0000', end: '2026-12-13T04:30:00+0000' }] }], assets: { D: { title: 'News' } } });
      return Response.json({ totalChannels: 60, channels: [{ channelId: 99951158, schedule: [{ assetId: 'B', start: '2026-12-13T03:30:00+0000', end: '2026-12-13T05:00:00+0000' }] }], assets: { B: { title: 'Chicago P.D.' } } });
    }) as unknown as typeof fetch;
    const xml = await xumoXmltv(f, now);
    expect(asked.filter((u) => u.includes('/epg/')).map((u) => /epg\/10006\/(\d+\/\d)\.json.*offset=(\d+)/.exec(u)!.slice(1).join('@')).sort()).toEqual(
      ['20261213/0@0', '20261213/0@50', '20261213/1@0', '20261213/1@50', '20261213/2@0', '20261213/2@50', '20261213/3@0', '20261213/3@50', '20261214/0@0', '20261214/0@50']);
    expect(xml).toContain('<channel id="xumo-99951158"><display-name>ION</display-name></channel>');
    expect(xml).toContain('<channel id="xumo-7"><display-name>Other</display-name></channel>');
    expect(xml).toContain('<programme start="20261213033000 +0000" stop="20261213050000 +0000" channel="xumo-99951158"><title>Chicago P.D.</title><sub-title>Pilot</sub-title><desc>A cop &amp; a case.</desc></programme>');
    expect(xml.match(/channel="xumo-99951158"/g)).toHaveLength(1);
    expect(xml).not.toContain('Old');
    expect(xml).not.toContain('Later');
  });
});

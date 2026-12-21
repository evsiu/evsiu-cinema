import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IptvOrg } from '../../server/src/live/iptvorg';

const cfg = { enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true };

describe('IptvOrg: what the relay learns survives a restart', () => {
  it('the winning stream per channel is written and read back by a new instance', () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-learn-'));
    const a = new IptvOrg(cfg, dir, 'k', (async () => new Response('')) as typeof fetch);
    a.history.noteWin('CNN', 'https://o/cnn.m3u8', 900);
    a.history.noteFail('https://dead/x.m3u8');
    a.saveLearned();
    const b = new IptvOrg(cfg, dir, 'k', (async () => new Response('')) as typeof fetch);
    expect(b.history.winner('cnn')).toMatchObject({ url: 'https://o/cnn.m3u8', ms: 900 });
    expect(b.history.failedRecently('https://dead/x.m3u8')).toBe(true);
  });

  it('a codec check on a slow origin no longer holds the tune-in: past the budget the stream is taken as H.264, the check goes on and is remembered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-avc-'));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = (async (u: string) => {
      if (u.includes('/slow/')) { await gate; return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="hvc1.1.6.L93"\nx.m3u8\n'); }
      return new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    (org as unknown as { m3u: string }).m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a" tvg-name="Slow" group-title="News",Slow\nhttps://o/slow/m.m3u8\n';
    const t0 = Date.now();
    expect(await org.avcUrlFor('Slow', 100)).toBe('https://o/slow/m.m3u8');
    expect(Date.now() - t0).toBeLessThan(1000);
    release();
    await new Promise((r) => setTimeout(r, 30));
    // the finished check is cached: this stream is HEVC-only, so a second ask skips it
    expect(await org.isHevc('https://o/slow/m.m3u8')).toBe(true);
    expect(await org.avcUrlFor('Slow', 100)).toBeUndefined();
  });

  it('4K source: the channel\'s HEVC-only stream whose ladder reaches 2160p (Bloomberg TV, Love Nature); none when the HEVC one stops at 1080p', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-uhd-'));
    const f = (async (u: string) => new Response(
      u.includes('/uhd/') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="hvc1.2.4.L123"\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=10000000,RESOLUTION=3840x2160,CODECS="hvc1.2.4.L153"\nb.m3u8\n'
        : u.includes('/hd-hevc/') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="hvc1.2.4.L123"\na.m3u8\n'
          : '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028"\na.m3u8\n')) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    const o = org as unknown as { m3u: string; altMap: Map<string, string[]> };
    o.m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="b" group-title="News",Bloomberg TV\nhttps://o/avc/m.m3u8\n#EXTINF:-1 tvg-id="c" group-title="News",Plain\nhttps://o/avc2/m.m3u8\n';
    o.altMap.set('bloomberg tv', ['https://o/hd-hevc/m.m3u8', 'https://o/uhd/m.m3u8']);
    o.altMap.set('plain', ['https://o/hd-hevc/p.m3u8']);
    expect(await org.uhdUrlFor('Bloomberg TV')).toBe('https://o/uhd/m.m3u8');
    expect(await org.uhdUrlFor('Plain')).toBeUndefined();
    // H.264 devices still get the H.264 feed first
    expect(await org.avcUrlFor('Bloomberg TV')).toBe('https://o/avc/m.m3u8');
  });

  it('HEVC-only: marked once every stream of the channel was seen HEVC; the TV app gets its HEVC stream; a version moves when that changes', async () => {
    const f = (async (u: string) => new Response(u.includes('/hevc/')
      ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,CODECS="hev1.1.6.L120.B0,mp4a.40.2"\na.m3u8\n'
      : '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1.640028"\na.m3u8\n')) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-hevconly-')), 'k', f);
    const o = org as unknown as { m3u: string; altMap: Map<string, string[]> };
    o.m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a",Try Guys\nhttps://o/hevc/t.m3u8\n#EXTINF:-1 tvg-id="b",Mixed\nhttps://o/hevc/m.m3u8\n';
    o.altMap.set('mixed', ['https://o/avc/m.m3u8']);
    // nothing checked yet: not marked (shown; the play path checks)
    expect(org.hevcOnly('Try Guys')).toBe(false);
    const v0 = org.playVersion;
    await org.isHevc('https://o/hevc/t.m3u8');
    await org.isHevc('https://o/hevc/m.m3u8');
    await org.isHevc('https://o/avc/m.m3u8');
    expect(org.playVersion).toBeGreaterThan(v0);
    expect(org.hevcOnly('Try Guys')).toBe(true);
    expect(org.hevcOnly('Mixed')).toBe(false);
    expect(org.hevcOnly('Unknown')).toBe(false);
    expect(org.hevcUrlFor('Try Guys')).toBe('https://o/hevc/t.m3u8');
    expect(await org.avcUrlFor('Try Guys')).toBeUndefined();
    expect(await org.avcUrlFor('Mixed')).toBe('https://o/avc/m.m3u8');
  });

  it('checkCodecs: every published stream not yet checked gets its codec, once', async () => {
    let n = 0;
    const f = (async (u: string) => { n++; return new Response(u.includes('/hevc/') ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="hvc1.2.4.L123"\na.m3u8\n' : '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640028"\na.m3u8\n'); }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-codecs-')), 'k', f);
    (org as unknown as { m3u: string }).m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a",A\nhttps://o/hevc/a.m3u8\n#EXTINF:-1 tvg-id="b",B\nhttps://o/avc/b.m3u8\n';
    expect(await org.checkCodecs()).toBe(2);
    expect(org.hevcOnly('A')).toBe(true);
    expect(org.hevcOnly('B')).toBe(false);
    const before = n;
    expect(await org.checkCodecs()).toBe(0);
    expect(n).toBe(before);
  });

  it('a name Jellyfin shortened (it reads a leading number as the channel number: "21 Jump Street" -> "Jump Street") still finds its streams', () => {
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-alias-')), 'k', (async () => new Response('')) as typeof fetch);
    const o = org as unknown as { m3u: string; altMap: Map<string, string[]> };
    o.m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a",21 Jump Street\nhttps://o/jump.m3u8\n#EXTINF:-1 tvg-id="b",60 Days In by A&E\nhttps://o/days.m3u8\n'
      + '#EXTINF:-1 tvg-id="c",24 Hours\nhttps://o/h24.m3u8\n#EXTINF:-1 tvg-id="d",48 Hours\nhttps://o/h48.m3u8\n#EXTINF:-1 tvg-id="e",Bold\nhttps://o/bold.m3u8\n#EXTINF:-1 tvg-id="f",4UV Bold\nhttps://o/4uv.m3u8\n';
    o.altMap.set('21 jump street', ['https://o/jump2.m3u8']);
    expect(org.urlFor('Jump Street')).toBe('https://o/jump.m3u8');
    expect(org.altsFor('Jump Street')).toEqual(['https://o/jump2.m3u8']);
    expect(org.urlFor('Days In by A&E')).toBe('https://o/days.m3u8');
    expect(org.urlFor('21 Jump Street')).toBe('https://o/jump.m3u8');
    // two channels shorten to the same name: neither is guessed
    expect(org.urlFor('Hours')).toBeUndefined();
    // a real channel of that name wins over a shortened one
    expect(org.urlFor('Bold')).toBe('https://o/bold.m3u8');
  });

  it('the real name comes from the listed name + its place in the lineup ("5 Cops" listed as "Cops" beside a real "Cops")', () => {
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-real-')), 'k', (async () => new Response('')) as typeof fetch);
    const o = org as unknown as { m3u: string };
    o.m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="a" tvg-chno="1",5 Cops\nhttps://o/5cops.m3u8\n#EXTINF:-1 tvg-id="b" tvg-chno="2",Cops\nhttps://o/cops.m3u8\n'
      + '#EXTINF:-1 tvg-id="c" tvg-chno="3",48 Hours\nhttps://o/h48.m3u8\n';
    expect(org.realName('Cops', '1')).toBe('5 Cops');
    expect(org.realName('Cops', '2')).toBe('Cops');
    expect(org.realName('Hours', '3')).toBe('48 Hours');
    expect(org.urlFor(org.realName('Cops', '1')!)).toBe('https://o/5cops.m3u8');
    // Jellyfin's copy is a sweep older (places shifted): the entry there is another channel, so nothing is guessed
    expect(org.realName('Cops', '3')).toBeUndefined();
    expect(org.realName('Cops', '3.1')).toBeUndefined();
    expect(org.realName('Cops', undefined)).toBeUndefined();
  });

  it('the codec check and the relay share ONE master-playlist fetch (a master only; a media playlist is always read fresh)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-share-'));
    const hits: string[] = [];
    const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.64001f"\nx.m3u8\n';
    const f = (async (u: string) => { hits.push(u); return new Response(u.includes('/media/') ? '#EXTM3U\n#EXTINF:6,\ns1.ts\n' : MASTER); }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    expect(org.sharedMaster('https://o/m/master.m3u8')).toBeUndefined();
    const check = org.isHevc('https://o/m/master.m3u8');
    // while the check is in flight, the relay can already join it
    const joined = org.sharedMaster('https://o/m/master.m3u8');
    expect(joined).toBeDefined();
    expect(await check).toBe(false);
    expect((await joined)?.text).toContain('#EXT-X-STREAM-INF');
    expect(org.sharedMaster('https://o/m/master.m3u8')).toBeDefined(); // still shared right after
    expect(hits).toEqual(['https://o/m/master.m3u8']);
    await org.isHevc('https://o/media/index.m3u8');
    await new Promise((r) => setTimeout(r, 10));
    expect(org.sharedMaster('https://o/media/index.m3u8')).toBeUndefined();
  });

  it('a stream a real play proved alive is not probed again by the next sweep', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'iptv-skip-'));
    const probed: string[] = [];
    const data: Record<string, unknown> = {
      channels: [{ id: 'A.us', name: 'A', country: 'US', categories: ['news'] }],
      streams: [{ channel: 'A.us', url: 'https://ok/a.m3u8', quality: '720p' }],
      feeds: [], logos: [],
    };
    const f = (async (u: string) => {
      const n = /\/(channels|streams|feeds|logos)\.json/.exec(u)?.[1];
      if (n) return new Response(JSON.stringify(data[n]));
      if (u.includes('github.com')) return new Response(JSON.stringify({ tree: [] }));
      probed.push(u);
      return new Response('#EXTM3U\n#EXTINF:4,\nseg.ts\n');
    }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, dir, 'k', f);
    org.noteHealthy('https://ok/a.m3u8');
    await org.refresh();
    expect(probed.filter((u) => u === 'https://ok/a.m3u8')).toEqual([]);
    expect(org.playlist()).toContain('https://ok/a.m3u8');
  });
});

describe('a starred channel never leaves the lineup (21 Dec 2026: ESPN)', () => {
  it('kept when none of its streams answer, and when the sources stop listing it; an unstarred one goes', async () => {
    const dead = new Set<string>();
    const row = (id: string) => ({ id: `${id}.us`, name: id, country: 'US', categories: ['news'] });
    let ids = ['Alpha', 'Beta', 'Gamma'];
    const f = (async (u: string) => {
      const n = /\/(channels|streams|feeds|logos)\.json/.exec(u)?.[1];
      if (n) return new Response(JSON.stringify(n === 'channels' ? ids.map(row) : n === 'streams' ? ids.map((i) => ({ channel: `${i}.us`, url: `https://s/${i}.m3u8`, quality: '720p' })) : []));
      if (u.includes('github.com')) return new Response(JSON.stringify({ tree: [] }));
      return dead.has(u) ? new Response('', { status: 404 }) : new Response('#EXTM3U\n#EXTINF:4,\nseg.ts\n');
    }) as unknown as typeof fetch;
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-star-')), 'k', f);
    org.starred = (n) => n === 'Beta';
    org.retired = (n) => n === 'Beta';
    const names = () => org.channelStreams().map((c) => c.name).sort();
    const number = () => /tvg-chno="([^"]+)"[^\n]*,Beta\n/.exec(org.playlist())?.[1];
    await org.refresh();
    expect(names()).toEqual(['Alpha', 'Beta', 'Gamma']);
    const num = number();
    dead.add('https://s/Beta.m3u8'); dead.add('https://s/Gamma.m3u8');
    await org.refresh();
    expect(names()).toEqual(['Alpha', 'Beta']);
    ids = ['Alpha'];
    await org.refresh();
    expect(names()).toEqual(['Alpha', 'Beta']);
    expect(org.urlFor('Beta')).toBe('https://s/Beta.m3u8');
    expect(number()).toBe(num);
    // every stream silent: that is the server's own trouble, the lineup stays as it was
    ids = ['Alpha', 'Gamma'];
    dead.add('https://s/Alpha.m3u8');
    await org.refresh();
    expect(names()).toEqual(['Alpha', 'Beta']);
  });
  it('a stream that showed only a card is left out of the race, unless it is all there is', () => {
    const org = new IptvOrg(cfg, mkdtempSync(join(tmpdir(), 'iptv-badurl-')), 'k', (async () => new Response('')) as typeof fetch);
    const o = org as unknown as { m3u: string; altMap: Map<string, string[]> };
    o.m3u = '#EXTM3U\n#EXTINF:-1 tvg-id="e" group-title="Sports",ESPN\nhttps://o/1.m3u8\n';
    o.altMap.set('espn', ['https://o/2.m3u8', 'https://o/3.m3u8']);
    org.badStream = (n, u) => n === 'ESPN' && u.endsWith('/2.m3u8');
    expect(org.altsFor('ESPN')).toEqual(['https://o/3.m3u8']);
    org.badStream = () => true;
    expect(org.altsFor('ESPN')).toHaveLength(2);
  });
});

import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildM3u, IptvOrg, probeStream, selectChannels, type IptvChannelRow, type IptvStreamRow } from '../../server/src/live/iptvorg';

const cfg = { countries: ['US'], languages: [] as string[], excludeCategories: ['shop'], maxChannels: 10 };
const ch = (id: string, over: Partial<IptvChannelRow> = {}): IptvChannelRow => ({ id, name: id, country: 'US', categories: ['news'], ...over });
const st = (channel: string, url: string, quality?: string, over: Partial<IptvStreamRow> = {}): IptvStreamRow => ({ channel, url, quality, ...over });

describe('iptv-org selection', () => {
  it('drops closed, adult, replaced, excluded, other-country and stream-less channels; keeps the best stream', () => {
    const out = selectChannels(
      [ch('a'), ch('b', { closed: '2020-01-01' }), ch('c', { is_nsfw: true }), ch('d', { categories: ['xxx'] }), ch('e', { country: 'FR' }), ch('f', { categories: ['shop'] }), ch('g'), ch('h', { replaced_by: 'a' })],
      [st('a', 'http://x/a480.m3u8', '480p'), st('a', 'https://x/a1080.m3u8', '1080p'), st('b', 'https://x/b.m3u8'), st('c', 'https://x/c.m3u8'), st('d', 'https://x/d.m3u8'), st('e', 'https://x/e.m3u8'), st('f', 'https://x/f.m3u8'), st('h', 'https://x/h.m3u8')],
      [], [], cfg,
    );
    expect(out.map((e) => e.id)).toEqual(['a']);
    expect(out[0]!.url).toBe('https://x/a1080.m3u8');
  });
  it('keeps two candidate slots for unlabelled streams so the ranker can measure them', () => {
    const labelled = Array.from({ length: 9 }, (_, i) => st('a', `https://x/l${i}.m3u8`, '720p'));
    const out = selectChannels([ch('a')], [...labelled, st('a', 'https://x/u1.m3u8'), st('a', 'https://x/u2.m3u8')], [], [], cfg);
    const all = [out[0]!.url, ...(out[0]!.alts ?? [])];
    expect(all).toHaveLength(8);
    expect(all).toContain('https://x/u1.m3u8');
    expect(all).toContain('https://x/u2.m3u8');
  });
  it('skips streams that need a user-agent / referrer or are not plain HLS over http(s)', () => {
    const out = selectChannels([ch('a'), ch('b'), ch('c'), ch('d')], [st('a', 'https://x/a.m3u8', '720p', { referrer: 'https://r' }), st('b', 'https://x/b.m3u8', '720p', { user_agent: 'x' }), st('c', 'rtmp://x/c'), st('d', 'https://x/d.m3u8')], [], [], cfg);
    expect(out.map((e) => e.id)).toEqual(['d']);
  });
  it('filters by language through the feeds, files channels under their category and numbers them', () => {
    const out = selectChannels([ch('a', { categories: ['sports'] }), ch('b', { categories: ['movies'] })], [st('a', 'https://x/a.m3u8'), st('b', 'https://x/b.m3u8')], [{ channel: 'a', id: 'x', languages: ['spa'] }, { channel: 'b', id: 'x', languages: ['eng'] }], [{ channel: 'b', url: 'https://l/b.png', in_use: true }], { ...cfg, languages: ['eng'] });
    expect(out.map((e) => [e.id, e.group, e.logo])).toEqual([['b', 'Movies', 'https://l/b.png']]);
    const m3u = buildM3u(out);
    expect(m3u).toContain('#EXTM3U');
    expect(m3u).toContain('tvg-id="b"');
    expect(m3u).toContain('group-title="Movies"');
    expect(m3u).toContain('tvg-chno="1"');
  });
  it('trims to maxChannels, HD first', () => {
    const chs = Array.from({ length: 5 }, (_, i) => ch(`c${i}`));
    const out = selectChannels(chs, chs.map((c, i) => st(c.id, `https://x/${i}.m3u8`, i % 2 ? '1080p' : '360p')), [], [], { ...cfg, maxChannels: 2 });
    expect(out).toHaveLength(2);
    expect(out.every((e) => e.quality === 1080)).toBe(true);
  });
});

describe('probe + service', () => {
  const okFetch = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  it('a stream is alive only if it answers with an HLS playlist', async () => {
    expect(await probeStream('https://x/a.m3u8', okFetch('#EXTM3U\n#EXT-X-VERSION:3'))).toBe(true);
    expect(await probeStream('https://x/a.m3u8', okFetch('<html>'))).toBe(false);
    expect(await probeStream('https://x/a.m3u8', okFetch('', 404))).toBe(false);
    expect(await probeStream('https://x/a.m3u8', (async () => { throw new Error('boom'); }) as unknown as typeof fetch)).toBe(false);
  });
  it('refresh publishes only live channels, keeps the old playlist when nothing answers, and guards the URL with a key', async () => {
    const data: Record<string, unknown> = { channels: [ch('a'), ch('b')], streams: [st('a', 'https://x/a.m3u8'), st('b', 'https://x/b.m3u8')], feeds: [], logos: [] };
    let dead = false;
    const f = (async (u: string) => {
      const name = /api\/(\w+)\.json/.exec(u)?.[1];
      if (name) return new Response(JSON.stringify(data[name]));
      if (dead || u.includes('/b.m3u8')) return new Response('', { status: 500 });
      return new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://cinema:3000', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, `/tmp/iptv-test-${process.pid}`, 'secret', f);
    const s = await org.refresh();
    expect(s.channels).toBe(1);
    expect(org.playlist()).toContain('tvg-id="a"');
    expect(org.playlist()).not.toContain('tvg-id="b"');
    expect(org.allows(org.key())).toBe(true);
    expect(org.allows('nope')).toBe(false);
    expect(org.playlistUrl()).toBe(`http://cinema:3000/iptv/playlist.m3u?k=${org.key()}`);
    dead = true;
    const s2 = await org.refresh();
    expect(s2.error).toMatch(/keeping the previous/);
    expect(org.playlist()).toContain('tvg-id="a"');
  });
});

describe('channel categories for the Live page', () => {
  it('maps a Jellyfin channel name back to its playlist group', async () => {
    const f = (async (u: string) => {
      const n = /api\/(\w+)\.json/.exec(u)?.[1];
      const data: Record<string, unknown> = { channels: [ch('a', { name: 'Alpha News', categories: ['news'] }), ch('b', { name: 'Beta Kids', categories: ['kids'] })], streams: [st('a', 'https://x/a.m3u8'), st('b', 'https://x/b.m3u8')], feeds: [], logos: [] };
      return n ? new Response(JSON.stringify(data[n])) : new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    const org = new IptvOrg({ enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true }, `/tmp/iptv-test2-${process.pid}`, 'k', f);
    await org.refresh();
    expect(org.groupOf('alpha news')).toBe('News');
    expect(org.groupOf('Beta Kids')).toBe('Kids');
    expect(org.groupOf('nope')).toBeUndefined();
  });
});

// Wasted-work audit (9 Dec 2026): a BFF restart (every deploy) used to re-sweep ~3,600 streams and make Jellyfin refresh its
// whole guide (minutes at 80-100 % CPU on the NAS) for a lineup that had not changed.
describe('restarts do not redo a recent sweep or re-kick Jellyfin', () => {
  const conf = { enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 10, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [], pluto: false, probe: true };
  const data: Record<string, unknown> = { channels: [ch('a', { name: 'Alpha' })], streams: [st('a', 'https://x/a1.m3u8', '1080p'), st('a', 'https://x/a2.m3u8', '720p')], feeds: [], logos: [] };
  const net = (async (u: string) => {
    const n = /api\/(\w+)\.json/.exec(u)?.[1];
    return n ? new Response(JSON.stringify(data[n])) : new Response('#EXTM3U');
  }) as unknown as typeof fetch;
  it('a restart within refreshHours keeps the playlist and its alternative streams, and schedules the sweep for when it is due', async () => {
    const dir = `/tmp/iptv-restart-${process.pid}-${Math.random()}`;
    const a = new IptvOrg(conf, dir, 'k', net);
    expect(a.dueIn()).toBe(0); // first run: sweep now
    await a.refresh();
    const alts = a.altsFor('Alpha');
    const b = new IptvOrg(conf, dir, 'k', net);
    expect(b.playlist()).toBe(a.playlist());
    expect(b.altsFor('Alpha')).toEqual(alts);
    expect(b.dueIn()).toBeGreaterThan(23 * 3600_000);
    expect(b.dueIn(Date.now() + 25 * 3600_000)).toBe(0);
  });
  it('a lineup swept under older rules is swept again at once, and CNN then plays only CNN (23 Dec 2026: every row listed for it was Cartoon Network)', async () => {
    const dir = `/tmp/iptv-rules-${process.pid}-${Math.random()}`;
    const toon = (n: string) => `https://turnerlive.warnermediacdn.com/hls/live/2023181/toonwest/noslate/VIDEO_${n}.m3u8`;
    const lists: Record<string, unknown> = { channels: [ch('CNN.us', { name: 'CNN' })], streams: [st('CNN.us', toon('1_5128000'), '1080p'), st('CNN.us', toon('3_1928000'), '720p')], feeds: [], logos: [] };
    const f = (async (u: string) => {
      const n = /api\/(\w+)\.json/.exec(u)?.[1];
      return n ? new Response(JSON.stringify(lists[n])) : new Response('#EXTM3U');
    }) as unknown as typeof fetch;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/playlist.m3u`, `#EXTM3U x-evsiu-numbers="1"\n#EXTINF:-1 tvg-id="CNN.us" tvg-name="CNN" tvg-chno="2" group-title="News",CNN\n${toon('1_5128000')}\n`);
    writeFileSync(`${dir}/refresh-state.json`, JSON.stringify({ refreshedAt: Date.now(), candidates: 1, alts: [['cnn', [toon('3_1928000')]]] }));
    const org = new IptvOrg(conf, dir, 'k', f);
    org.starred = () => true;
    expect(org.dueIn()).toBe(0);
    await org.refresh();
    expect([org.urlFor('CNN'), ...org.altsFor('CNN')]).toEqual(['https://p13.usnlive.com/stream/cnn.m3u8']);
    expect(org.headersFor(org.urlFor('CNN')!)).toMatchObject({ referer: 'https://usnewson.com' });
    expect(org.dueIn()).toBeGreaterThan(23 * 3600_000);
    expect(new IptvOrg(conf, dir, 'k', f).dueIn()).toBeGreaterThan(23 * 3600_000);
  });
  it('register kicks the Jellyfin guide refresh only when the playlist or guide changed', async () => {
    const dir = `/tmp/iptv-kick-${process.pid}-${Math.random()}`;
    const kicks: string[] = [];
    const lan = (async (u: string, o?: RequestInit) => {
      if (u.endsWith('/System/Configuration/livetv')) return new Response(JSON.stringify({ TunerHosts: [{ Url: 'http://c:1/iptv/playlist.m3u?k=' }], ListingProviders: [] }));
      if (u.endsWith('/ScheduledTasks')) return new Response(JSON.stringify([{ Id: 'rg', Key: 'RefreshGuide', State: 'Idle' }]));
      if (u.includes('/ScheduledTasks/Running/')) kicks.push(String(o?.method));
      return new Response('{}');
    }) as unknown as typeof fetch;
    const a = new IptvOrg(conf, dir, 'k', net, undefined, undefined, lan);
    await a.refresh();
    await a.register('http://jf', 'x');
    expect(kicks).toHaveLength(1);
    await a.register('http://jf', 'x');
    const b = new IptvOrg(conf, dir, 'k', net, undefined, undefined, lan); // a restart
    await b.register('http://jf', 'x');
    expect(kicks).toHaveLength(1);
    data.channels = [ch('a', { name: 'Alpha' }), ch('z', { name: 'Zed' })];
    data.streams = [...(data.streams as IptvStreamRow[]), st('z', 'https://x/z.m3u8')];
    await b.refresh();
    await b.register('http://jf', 'x');
    expect(kicks).toHaveLength(2);
  });
});

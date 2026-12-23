import { spawnSync } from 'node:child_process';
import { createCipheriv } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ChannelCheck, fetchSample, ffmpegCheckArgs, ffmpegSoundArgs, hasProgrammeSound, judgeFrames, mediaSegments, parseSignalStats, spawnCheckRunner, type FrameStat } from '../../server/src/live/channelcheck';
import { feedFamily, misfiledStreams, selectChannels, streamKey } from '../../server/src/live/iptvorg';
import { hideCheckedChannels } from '../../shared/channel-health';
import { orderByNumber } from '../../shared/live/channelOrder';
import type { LiveChannel } from '../../shared/types';

// the real iptv-org rows of 8 Dec 2026: Cartoon Network's West feed was filed under CNN, so CNN played Cartoon Network's break card
const TURNER = [
  { channel: 'CartoonNetwork.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023160/tooneast/noslate/VIDEO_3_1928000.m3u8' },
  { channel: 'CartoonNetwork.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023160/tooneast/noslate/VIDEO_1_5128000.m3u8' },
  { channel: 'CNN.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023181/toonwest/noslate/VIDEO_1_5128000.m3u8', quality: '1080p' },
  { channel: 'CNN.us', url: 'https://p13.usnlive.com/stream/cnn.m3u8' },
  { channel: 'TBS.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023172/tbseast/slate/VIDEO_0_3564000.m3u8' },
  { channel: 'TBS.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023174/tbswest/slate/VIDEO_0_3564000.m3u8' },
  { channel: 'AdultSwim.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023183/aseast/noslate/VIDEO_1_5128000.m3u8' },
];

describe('misfiled twin feeds', () => {
  it('groups regional twins by their address without the east / west ending and numbers', () => {
    expect(feedFamily(TURNER[0]!.url)).toBe(feedFamily(TURNER[2]!.url));
    expect(feedFamily(TURNER[4]!.url)).toBe(feedFamily(TURNER[5]!.url));
    expect(feedFamily(TURNER[0]!.url)).not.toBe(feedFamily(TURNER[4]!.url));
    expect(feedFamily('https://p13.usnlive.com/stream/cnn.m3u8')).toBeUndefined();
  });
  it('drops only the stream a minority channel claims from another channel\'s family', () => {
    expect([...misfiledStreams(TURNER)]).toEqual([streamKey('CNN.us', TURNER[2]!.url)]);
  });
  // iptv-org's rows of 23 Dec 2026: two toonwest rows under CNN, two tooneast rows under Cartoon Network
  const TIE = [TURNER[0]!, TURNER[1]!, TURNER[2]!, { channel: 'CNN.us', url: 'https://turnerlive.warnermediacdn.com/hls/live/2023181/toonwest/noslate/VIDEO_3_1928000.m3u8' }];
  it('CNN loses Cartoon Network West on a 2-2 tie, as the majority, and with no Cartoon Network row left to compare', () => {
    const cnn = [streamKey('CNN.us', TIE[2]!.url), streamKey('CNN.us', TIE[3]!.url)];
    expect([...misfiledStreams(TIE)]).toEqual(cnn);
    expect([...misfiledStreams(TIE.slice(1))]).toEqual(cnn);
    expect([...misfiledStreams(TIE.slice(2))]).toEqual(cnn);
  });
  const row = (channel: string, path: string) => ({ channel, url: `https://cdn.example/${path}/index.m3u8` });
  it('any other channel: the address\'s own word decides before the count does', () => {
    expect([...misfiledStreams([row('TBS.us', '1/tbseast'), row('HLN.us', '2/tbswest'), row('HLN.us', '3/tbswest')])]).toEqual([streamKey('HLN.us', 'https://cdn.example/2/tbswest/index.m3u8'), streamKey('HLN.us', 'https://cdn.example/3/tbswest/index.m3u8')]);
  });
  it('a tie the address says nothing about is no evidence: both keep their streams', () => {
    expect(misfiledStreams([row('A.us', '1/feedeast'), row('B.us', '2/feedwest')]).size).toBe(0);
    expect(misfiledStreams([row('CNN.us', '1/cnneast'), row('CNNInternational.us', '2/cnnwest')]).size).toBe(0);
  });
  it('an address listed under both channels stays with the right one', () => {
    expect([...misfiledStreams([TURNER[0]!, { ...TURNER[0]!, channel: 'CNN.us' }])]).toEqual([streamKey('CNN.us', TURNER[0]!.url)]);
  });
  it('CNN is published with its own feed, not Cartoon Network West', () => {
    const channels = [
      { id: 'CNN.us', name: 'CNN', country: 'US', categories: ['news'] },
      { id: 'CartoonNetwork.us', name: 'Cartoon Network', country: 'US', categories: ['animation'] },
    ];
    const out = selectChannels(channels as never, TURNER as never, [], [], { countries: [], languages: [], excludeCategories: [], maxChannels: 100 }, new Map());
    const cnn = out.find((e) => e.id === 'CNN.us')!;
    expect([cnn.url, ...(cnn.alts ?? [])]).toEqual(['https://p13.usnlive.com/stream/cnn.m3u8']);
    expect(out.find((e) => e.id === 'CartoonNetwork.us')!.alts).toHaveLength(1);
  });
});

const stats = (frames: Partial<FrameStat>[]) => frames.map((f, i) => `frame:${i}    pts:${i}    pts_time:${i / 4}\nlavfi.signalstats.YAVG=${f.yavg ?? 100}\nlavfi.signalstats.YHIGH=${f.yhigh ?? 180}\nlavfi.signalstats.YDIF=${f.ydif ?? 0}\n`).join('');

describe('picture verdict', () => {
  it('reads ffmpeg signalstats output', () => {
    expect(parseSignalStats(stats([{ yavg: 16.5, yhigh: 17, ydif: 0 }, { ydif: 3.25 }]))).toEqual([{ yavg: 16.5, yhigh: 17, ydif: 0 }, { yavg: 100, yhigh: 180, ydif: 3.25 }]);
  });
  it('moving picture plays; black, frozen and nothing are not', () => {
    const f = (yhigh: number, ydif: number) => Array.from({ length: 16 }, () => ({ yavg: 80, yhigh, ydif }));
    expect(judgeFrames(f(180, 2.3))).toBe('ok');           // CNN FAST measured 2.3 mean YDIF
    expect(judgeFrames(f(17, 0))).toBe('black');
    expect(judgeFrames(f(34, 5.1))).toBe('ok');             // a dark film scene (Gravitas Movies, measured) still moves
    expect(judgeFrames(f(180, 0.1))).toBe('still');
    expect(judgeFrames([])).toBe('dead');
    expect(judgeFrames(f(180, 0.1).slice(0, 2))).toBe('ok'); // too short to call frozen
  });
});

describe('media playlist sample', () => {
  it('tracks the key, IV and sequence of each segment', () => {
    const segs = mediaSegments('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:41\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-KEY:METHOD=AES-128,URI="k1"\n#EXTINF:6,\na.ts\n#EXT-X-KEY:METHOD=AES-128,URI="k2",IV=0x0000000000000000000000000000000A\n#EXTINF:6,\nb.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:6,\nc.ts\n');
    expect(segs.map((s) => [s.uri, s.seq, s.key?.uri ?? null, s.map])).toEqual([['a.ts', 41, 'k1', 'init.mp4'], ['b.ts', 42, 'k2', 'init.mp4'], ['c.ts', 43, null, 'init.mp4']]);
    expect(segs[1]!.key!.iv!.readUInt8(15)).toBe(10);
  });
  it('decrypts an AES-128 segment (IV from the media sequence) before ffmpeg sees it', async () => {
    const key = Buffer.alloc(16, 7);
    const iv = Buffer.alloc(16); iv.writeUInt32BE(8, 12);
    const plain = Buffer.alloc(8192, 0x47);
    const c = createCipheriv('aes-128-cbc', key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    const files: Record<string, string | Buffer> = {
      'https://x.test/live.m3u8': '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6,\ns7.ts\n#EXTINF:6,\ns8.ts\n#EXTINF:6,\ns9.ts\n',
      'https://x.test/key.bin': key,
      'https://x.test/s8.ts': enc,
    };
    const f = (async (u: string) => { const b = files[u]; return b === undefined ? new Response('no', { status: 404 }) : new Response(b as BodyInit, { status: 200 }); }) as unknown as typeof fetch;
    const got = await fetchSample('https://x.test/live.m3u8', f);
    expect(Buffer.isBuffer(got) && got.subarray(0, plain.length).equals(plain)).toBe(true);
  });
});

describe('ChannelCheck', () => {
  const make = (verdicts: Record<string, string>, t: { now: number }) => {
    const files: Record<string, string | Buffer> = {};
    for (const u of Object.keys(verdicts)) { files[u] = '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n'; files[new URL('a.ts', u).toString()] = Buffer.alloc(5000, 1); }
    const f = (async (u: string) => (files[u] === undefined ? new Response('', { status: 404 }) : new Response(files[u]! as BodyInit, { status: 200 }))) as unknown as typeof fetch;
    // the runner answers by which stream's bytes it got: every fake stream has the same bytes, so the URL order decides through `verdicts`
    let calls = 0;
    const order = Object.values(verdicts);
    const run = async () => {
      const v = order[calls++ % order.length];
      return v === 'ok' ? stats(Array.from({ length: 16 }, () => ({ ydif: 3 }))) : v === 'black' ? stats(Array.from({ length: 16 }, () => ({ yhigh: 16 }))) : '';
    };
    return new ChannelCheck({ channels: () => [], fetch: f, run, file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0 });
  };
  it('one bad check never hides; two, 30 min apart, do; one good check shows it again', () => {
    const t = { now: 0 };
    const c = make({}, t);
    c.record('Blank TV', 'black', undefined);
    expect(c.isHidden('blank tv')).toBe(false);
    t.now += 5 * 60_000;
    c.record('Blank TV', 'still', undefined);
    expect(c.isHidden('Blank TV')).toBe(false);          // too soon: one bad moment
    t.now += 30 * 60_000;
    const s = c.record('Blank TV', 'black', undefined);
    expect(c.isHidden('Blank TV')).toBe(true);
    expect(c.count()).toBe(1);
    expect(s.next - t.now).toBe(3600_000);                // backoff grows while it stays bad
    const v = c.version;
    c.record('Blank TV', 'ok', undefined);
    expect(c.isHidden('Blank TV')).toBe(false);
    expect(c.version).toBe(v + 1);
  });
  it('a still picture needs a third look before it hides', () => {
    const t = { now: 0 };
    const c = make({}, t);
    c.record('Music', 'still', undefined);
    t.now += 31 * 60_000;
    c.record('Music', 'still', undefined);
    expect(c.isHidden('Music')).toBe(false);
    t.now += 31 * 60_000;
    c.record('Music', 'still', undefined);
    expect(c.isHidden('Music')).toBe(true);
  });
  it('tries the channel\'s other streams and remembers the one that plays', async () => {
    const t = { now: 0 };
    const c = make({ 'https://a.test/1.m3u8': 'black', 'https://b.test/2.m3u8': 'ok' }, t);
    const s = await c.checkOne('News', ['https://a.test/1.m3u8', 'https://b.test/2.m3u8']);
    expect(s.verdict).toBe('ok');
    expect(c.workingUrl('News')).toBe('https://b.test/2.m3u8');
  });
  it('a stream that plays but takes too long to deliver one segment is slow: a faster stream of the channel wins; slow everywhere hides after three looks', async () => {
    const t = { now: 0 };
    const files: Record<string, string | Buffer> = {};
    for (const u of ['https://slow.test/1.m3u8', 'https://fast.test/2.m3u8']) { files[u] = '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n'; files[new URL('a.ts', u).toString()] = Buffer.alloc(5000, 1); }
    const f = (async (u: string) => {
      if (u.startsWith('https://slow.test/')) await new Promise((r) => setTimeout(r, 700));
      return files[u] === undefined ? new Response('', { status: 404 }) : new Response(files[u]! as BodyInit, { status: 200 });
    }) as unknown as typeof fetch;
    const run = async () => stats(Array.from({ length: 16 }, () => ({ ydif: 3 })));
    const c = new ChannelCheck({ channels: () => [], fetch: f, run, file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0, slowMs: 500 });
    const s = await c.checkOne('Mixed', ['https://slow.test/1.m3u8', 'https://fast.test/2.m3u8']);
    expect(s.verdict).toBe('ok');
    expect(c.workingUrl('Mixed')).toBe('https://fast.test/2.m3u8');
    for (let i = 0; i < 3; i++) {
      expect((await c.checkOne('30A', ['https://slow.test/1.m3u8'])).verdict).toBe('slow');
      expect(c.isHidden('30A')).toBe(i === 2);
      t.now += 31 * 60_000;
    }
  });
  it('a channel whose streams do not answer is dead', async () => {
    const c = make({}, { now: 0 });
    expect((await c.checkOne('Gone', ['https://nowhere.test/x.m3u8'])).verdict).toBe('dead');
  });
  it('sweeps only channels that are due and forgets ones that left the lineup', async () => {
    const t = { now: 0 };
    let list = [{ name: 'A', urls: ['https://nowhere.test/a.m3u8'] }, { name: 'B', urls: ['https://nowhere.test/b.m3u8'] }];
    const f = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    const c = new ChannelCheck({ channels: () => list, fetch: f, run: async () => '', file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0 });
    expect(await c.sweep()).toBe(2);
    expect(await c.sweep()).toBe(0);                      // nothing due yet
    t.now += 31 * 60_000;
    list = [list[0]!];
    expect(await c.sweep()).toBe(1);
    expect(c.isHidden('A')).toBe(true);
    expect(c.state('B')).toBeUndefined();
  });
});

const ch = (name: string, extra: Partial<LiveChannel> = {}): LiveChannel => ({ id: name, name, programs: [{ id: 'p' }], ...extra }) as unknown as LiveChannel;

describe('guide', () => {
  const hidden = (names: string[]) => ({ isHidden: (n: string) => names.includes(n), count: () => names.length });
  it('leaves hidden free channels out, keeps antenna channels, greys a hidden favourite', () => {
    const l = [ch('Blank'), ch('Fav', { favorite: true }), ch('KAET', { source: 'antenna' }), ch('CNN')];
    const out = hideCheckedChannels(l, hidden(['Blank', 'Fav', 'KAET']));
    expect(out.map((c) => [c.name, !!c.dead])).toEqual([['Fav', true], ['KAET', false], ['CNN', false]]);
    expect(hideCheckedChannels(l, hidden([]))).toBe(l);
  });
  it('no guide, dead or favourite: every channel stays at its number (Edison 15 Dec 2026)', () => {
    const l = [ch('NoGuide', { programs: [], number: '300' }), ch('Dead', { dead: true, number: '301' }), ch('Guide', { number: '302' }), ch('FavNoGuide', { programs: [], favorite: true, number: '303' })];
    expect(orderByNumber(l)).toBe(l);
  });
});

describe('ffmpeg missing', () => {
  it('a runner that cannot start answers null, not an empty (dead) result', async () => {
    expect(await spawnCheckRunner('/nonexistent/ffmpeg-xyz')(['-version'], Buffer.alloc(0), 2000)).toBeNull();
  });
});

// the real ffmpeg on generated clips (skipped where ffmpeg is not installed): guards the filter's escaping, which fails silently
const hasFfmpeg = (() => { try { return spawnSync('ffmpeg', ['-version']).status === 0; } catch { return false; } })();
describe.skipIf(!hasFfmpeg)('ffmpeg judges real clips', () => {
  const clip = (src: string) => spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `${src}:size=320x180:rate=25`, '-t', '3', '-c:v', 'libx264', '-f', 'mpegts', 'pipe:1'], { maxBuffer: 1e7 }).stdout as Buffer;
  it.each([['testsrc2=rate=25', 'ok'], ['color=black', 'black'], ['color=red', 'still']])('%s -> %s', async (src, want) => {
    expect(judgeFrames(parseSignalStats((await spawnCheckRunner()(ffmpegCheckArgs(), clip(src), 20_000)) ?? ''))).toBe(want);
  });
});

describe('retired channels (dead for a week leave the lineup)', () => {
  const H = 3600_000;
  const mk = (t: { now: number }, list: () => { name: string; urls: string[] }[] = () => []) =>
    new ChannelCheck({ channels: list, fetch: (async () => new Response('', { status: 404 })) as unknown as typeof fetch, run: async () => '', file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0 });
  it('dead on every check for 7 days retires; a still picture (music card) never does; it comes back for a fresh look after 30 days', () => {
    const t = { now: 1_000 * H };
    const c = mk(t);
    c.record('Gone', 'dead', undefined);
    c.record('Quiet', 'still', undefined);
    t.now += 1 * H;
    c.record('Gone', 'dead', undefined);
    for (let i = 0; i < 3; i++) c.record('Quiet', 'still', undefined);
    expect(c.isHidden('Gone')).toBe(true);
    expect(c.retired('Gone')).toBe(false);
    t.now += 7 * 24 * H;
    c.record('Gone', 'dead', undefined);
    c.record('Quiet', 'still', undefined);
    expect(c.retired('Gone')).toBe(true);
    expect(c.retired('Quiet')).toBe(false);
    t.now += 31 * 24 * H;
    expect(c.retired('Gone')).toBe(false);
  });
  it('a channel that plays once is never retired', () => {
    const t = { now: 1_000 * H };
    const c = mk(t);
    c.record('Flaky', 'dead', undefined);
    t.now += 1 * H;
    c.record('Flaky', 'dead', undefined);
    t.now += 4 * 24 * H;
    c.record('Flaky', 'ok', undefined);
    t.now += 4 * 24 * H;
    c.record('Flaky', 'dead', undefined);
    expect(c.retired('Flaky')).toBe(false);
  });
  it('a sweep keeps a retired channel\'s state while it is out of the lineup', async () => {
    const t = { now: 1_000 * H };
    const c = mk(t, () => []);
    c.record('Gone', 'dead', undefined);
    t.now += 8 * 24 * H;
    c.record('Gone', 'dead', undefined);
    c.record('Hidden only', 'dead', undefined);
    expect(c.retired('Gone')).toBe(true);
    await c.sweep();
    expect(c.retired('Gone')).toBe(true);
    expect(c.state('Hidden only')).toBeUndefined();
  });
});

describe('a press on a hidden channel looks at it again (14 Dec 2026: ESPN showed its source\'s "not available" card)', () => {
  const H = 3600_000;
  it('re-checks at once, at most once a minute, and a channel that plays again is shown', async () => {
    const t = { now: 1_000 * H };
    let picture: 'black' | 'ok' = 'black';
    const files: Record<string, string | Buffer> = { 'http://espn.test/i.m3u8': '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n', 'http://espn.test/a.ts': Buffer.alloc(5000, 1) };
    const f = (async (u: string) => (files[u] === undefined ? new Response('', { status: 404 }) : new Response(files[u]! as BodyInit, { status: 200 }))) as unknown as typeof fetch;
    let runs = 0;
    const run = async () => { runs++; return stats(Array.from({ length: 16 }, () => (picture === 'ok' ? { ydif: 3 } : { yhigh: 16 }))); };
    const c = new ChannelCheck({ channels: () => [{ name: 'ESPN', urls: ['http://espn.test/i.m3u8'] }], fetch: f, run, file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0 });
    c.record('ESPN', 'black', undefined);
    t.now += H;
    c.record('ESPN', 'black', undefined);
    expect(c.isHidden('ESPN')).toBe(true);
    expect(await c.look('ESPN')).toBe(false);
    expect(runs).toBe(1);
    expect(c.isHidden('ESPN')).toBe(true); // still the card
    picture = 'ok';
    expect(await c.look('ESPN')).toBeUndefined(); // a second press a moment later: not again so soon
    expect(runs).toBe(1);
    t.now += 61_000;
    expect(await c.look('ESPN')).toBe(true);
    expect(runs).toBe(2);
    expect(c.isHidden('ESPN')).toBe(false);
    expect(await c.look('Not in the lineup')).toBeUndefined();
    expect(runs).toBe(2);
  });
  it('a "not available" card (white words on black, under a tenth of the picture) reads as no picture', () => {
    expect(judgeFrames(Array.from({ length: 16 }, () => ({ yavg: 22, yhigh: 18, ydif: 0 })))).toBe('black');
  });
});

describe('the status is right (21 Dec 2026: "sometimes its not accurate")', () => {
  const M = 60_000;
  const lv = (v: number[]) => v.map((x) => `lavfi.astats.Overall.RMS_level=${x}\n`).join('');
  const music = lv(Array.from({ length: 40 }, (_, i) => -20 - (i % 7)));
  const still = stats(Array.from({ length: 16 }, () => ({ ydif: 0 })));
  const moving = stats(Array.from({ length: 16 }, () => ({ ydif: 3 })));
  /** streams by host: 'ok' moves, 'still' is a card, 'music' a card with music, anything else does not answer */
  const make = (streams: Record<string, string>, t: { now: number }, o: Partial<ConstructorParameters<typeof ChannelCheck>[0]> = {}) => {
    const seen: string[] = [];
    const f = (async (u: string) => {
      const kind = streams[new URL(u).host];
      if (!kind) return new Response('', { status: 404 });
      if (u.endsWith('.m3u8')) { seen.push(new URL(u).host); return new Response('#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n'); }
      return new Response(Buffer.alloc(5000, kind.charCodeAt(0)) as unknown as BodyInit);
    }) as unknown as typeof fetch;
    const run = async (args: string[], input: Buffer) => {
      const kind = String.fromCharCode(input[0]!);
      if (args.includes('-vn')) return kind === 'm' ? music : lv(Array.from({ length: 40 }, () => -120));
      return kind === 'o' ? moving : still;
    };
    const c = new ChannelCheck({ channels: () => Object.keys(streams).map((h) => ({ name: h.split('.')[0]!, urls: [`http://${h}/i.m3u8`] })), fetch: f, run, file: join(mkdtempSync(join(tmpdir(), 'cc-')), 'c.json'), now: () => t.now, gapMs: 0, ...o });
    return { c, seen };
  };
  it('programme sound: music or speech moves; silence, a test tone and too little sound are not a programme', () => {
    expect(hasProgrammeSound(music)).toBe(true);
    expect(hasProgrammeSound(lv(Array.from({ length: 40 }, () => -120)))).toBe(false);
    expect(hasProgrammeSound(lv(Array.from({ length: 40 }, (_, i) => -18 + (i % 2) * 0.1)))).toBe(false);
    expect(hasProgrammeSound(lv([-20, -30]))).toBe(false);
    expect(hasProgrammeSound('lavfi.astats.Overall.RMS_level=-inf\n'.repeat(30))).toBe(false);
  });
  it('a music channel\'s still card is on air; a silent card is not', async () => {
    const { c } = make({ 'radio.test': 'music', 'card.test': 'still' }, { now: 0 });
    expect((await c.checkOne('radio', ['http://radio.test/i.m3u8'])).verdict).toBe('ok');
    expect((await c.checkOne('card', ['http://card.test/i.m3u8'])).verdict).toBe('still');
  });
  it('an outage of the server itself is not counted against any channel', async () => {
    const t = { now: 0 };
    let up = false;
    const { c } = make({}, t, { channels: () => [{ name: 'A', urls: ['http://a.test/i.m3u8'] }, { name: 'B', urls: ['http://b.test/i.m3u8'] }], online: async () => up });
    expect(await c.sweep()).toBe(0);
    expect(c.state('A')).toBeUndefined();
    expect(await c.look('A')).toBeUndefined();
    up = true;
    expect(await c.sweep()).toBe(2);
    expect(c.state('A')!.verdict).toBe('dead');
  });
  it('starred channels come first and are looked at every 10 minutes, up or down; the rest every 6 hours', async () => {
    const t = { now: 0 };
    const { c, seen } = make({ 'one.test': 'ok', 'two.test': 'ok', 'espn.test': 'ok' }, t, { starred: (n) => n === 'espn' });
    expect(await c.sweep()).toBe(3);
    expect(seen[0]).toBe('espn.test');
    t.now += 11 * M;
    expect(await c.sweep()).toBe(1);
    expect(seen.at(-1)).toBe('espn.test');
    t.now += 6 * 60 * M;
    expect(await c.sweep()).toBe(3);
  });
  it('a starred channel that goes off air says so after two looks 10 minutes apart, and is back at the first good one', async () => {
    const t = { now: 0 };
    const streams: Record<string, string> = { 'espn.test': 'ok' };
    const back: string[] = [];
    const { c } = make(streams, t, { channels: () => [{ name: 'espn', urls: ['http://espn.test/i.m3u8'] }], starred: () => true, onOk: (n) => back.push(n) });
    await c.sweep();
    delete streams['espn.test'];
    t.now += 10 * M; await c.sweep();
    expect(c.isHidden('espn')).toBe(false);
    t.now += 10 * M; await c.sweep();
    expect(c.isHidden('espn')).toBe(true);
    streams['espn.test'] = 'ok';
    t.now += 10 * M; await c.sweep();
    expect(c.isHidden('espn')).toBe(false);
    expect(back).toEqual(['espn', 'espn']);
  });
  it('remembers which of a channel\'s streams showed only a card while another plays', async () => {
    const { c } = make({ 'card.test': 'still', 'good.test': 'ok' }, { now: 0 });
    await c.checkOne('ESPN', ['http://card.test/i.m3u8', 'http://good.test/i.m3u8']);
    expect(c.workingUrl('ESPN')).toBe('http://good.test/i.m3u8');
    expect(c.isBadStream('ESPN', 'http://card.test/i.m3u8')).toBe(true);
    expect(c.isBadStream('ESPN', 'http://good.test/i.m3u8')).toBe(false);
  });
  it('a press and the sweep at the same moment are one check, not two bad marks', async () => {
    const { c } = make({ 'espn.test': 'still' }, { now: 0 });
    const [a, b] = await Promise.all([c.checkOne('espn', ['http://espn.test/i.m3u8']), c.checkOne('espn', ['http://espn.test/i.m3u8'])]);
    expect(a).toBe(b);
    expect(a.bad).toBe(1);
  });
  it.skipIf(!hasFfmpeg)('the real ffmpeg tells music from a tone and from silence', async () => {
    const clip = (src: string) => spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:size=320x180:rate=25', '-f', 'lavfi', '-i', src, '-t', '4', '-c:v', 'libx264', '-c:a', 'aac', '-f', 'mpegts', 'pipe:1'], { maxBuffer: 1e7 }).stdout as Buffer;
    const hear = async (src: string) => hasProgrammeSound((await spawnCheckRunner()(ffmpegSoundArgs(), clip(src), 20_000)) ?? '');
    expect(await hear("aevalsrc='0.4*sin(880*t)*abs(sin(3*t))'")).toBe(true);
    expect(await hear('sine=frequency=1000')).toBe(false);
    expect(await hear('anullsrc')).toBe(false);
  });
});

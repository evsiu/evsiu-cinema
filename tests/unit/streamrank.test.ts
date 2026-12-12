import { describe, expect, it } from 'vitest';
import { dominatedRungs, measureStream, parseMaster, pruneDominated, rankStreams, streamScore, usableVariants } from '../../server/src/live/streamrank';
import { pickStartVariant } from '../../server/src/live/livestart';

const seg = (n: number) => new Uint8Array(n);
function fakeFetch(map: Record<string, { body: string | Uint8Array; delay?: number }>): typeof fetch {
  return (async (u: string) => {
    const hit = map[String(u)];
    if (!hit) return new Response('nope', { status: 404 });
    if (hit.delay) await new Promise((r) => setTimeout(r, hit.delay));
    return new Response(hit.body as BodyInit, { status: 200 });
  }) as unknown as typeof fetch;
}
const media = (n: number, dur = 6) => `#EXTM3U\n#EXT-X-TARGETDURATION:${dur}\n${Array.from({ length: n }, (_, i) => `#EXTINF:${dur}.0,\ns${i}.ts`).join('\n')}\n`;

describe('stream ranking', () => {
  it('parses a master playlist', () => {
    const v = parseMaster('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="hvc1.2.2.L120,mp4a.40.2"\nv/a.m3u8\n', 'https://x.test/m/index.m3u8');
    expect(v).toEqual([{ url: 'https://x.test/m/v/a.m3u8', bw: 1500000, hevc: true, height: 720, fps: 0 }]);
  });
  it('measures the real bitrate of a segment, not the advertised one', async () => {
    const f = fakeFetch({
      'https://a.test/i.m3u8': { body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720\nv.m3u8\n' },
      'https://a.test/v.m3u8': { body: media(4) },
      'https://a.test/s2.ts': { body: seg(100_000) }, // 100 kB over 6 s = 133 kbps
    });
    const m = await measureStream('https://a.test/i.m3u8', f);
    expect(m.ok).toBe(true);
    expect(m.kbps).toBe(133);
    expect(m.height).toBe(720);
  });
  it('puts the stream that really delivers first, and a dead or too-slow one last', async () => {
    const f = fakeFetch({
      'https://poor.test/i.m3u8': { body: media(4) },
      'https://poor.test/s2.ts': { body: seg(100_000) },
      'https://good.test/i.m3u8': { body: media(4) },
      'https://good.test/s2.ts': { body: seg(800_000) }, // ~1 Mbps
      'https://slow.test/i.m3u8': { body: media(4, 1) },
      'https://slow.test/s2.ts': { body: seg(900_000), delay: 1500 }, // slower than real time
    });
    const { ranked } = await rankStreams([['https://poor.test/i.m3u8', 'https://slow.test/i.m3u8', 'https://good.test/i.m3u8', 'https://dead.test/i.m3u8']], f);
    expect(ranked[0]).toEqual(['https://good.test/i.m3u8', 'https://poor.test/i.m3u8', 'https://slow.test/i.m3u8', 'https://dead.test/i.m3u8']);
  });
  it('times three segments and judges a source by its worst one', async () => {
    const f = fakeFetch({
      'https://flaky.test/i.m3u8': { body: media(6, 1) },
      'https://flaky.test/s4.ts': { body: seg(60_000) },
      'https://flaky.test/s3.ts': { body: seg(60_000), delay: 1300 }, // one segment slower than it plays
      'https://flaky.test/s2.ts': { body: seg(60_000) },
    });
    const m = await measureStream('https://flaky.test/i.m3u8', f);
    expect(m.samples).toBe(3);
    expect(m.ratio).toBeGreaterThan(1);
  });
  it('prefers a steady source with headroom over a slightly higher but marginal one', () => {
    const steady = { ok: true, kbps: 950, ratio: 0.29, hevc: false, height: 540, https: true };
    const marginal = { ok: true, kbps: 1100, ratio: 0.75, hevc: false, height: 720, https: true };
    expect(streamScore(steady)).toBeGreaterThan(streamScore(marginal));
    // with 2x headroom or more, the better picture still wins
    expect(streamScore({ ...marginal, ratio: 0.45 })).toBeGreaterThan(streamScore({ ...steady, kbps: 600 }));
  });
  it('scores HEVC below equal H.264, and leaves single-stream channels alone', async () => {
    const base = { ok: true, kbps: 1000, ratio: 0.2, hevc: false, height: 1080, https: true };
    expect(streamScore({ ...base, hevc: true })).toBeLessThan(streamScore(base));
    const r = await rankStreams([['https://only.test/i.m3u8']], fakeFetch({}));
    expect(r.ranked).toEqual([['https://only.test/i.m3u8']]);
    expect(r.measured).toBe(0);
  });
});

import { channelsForLeague, leagueById } from '../../shared/sports';
describe('channels for a league', () => {
  const ch = (id: string, name: string, title?: string) => ({ id, name, number: id, programs: title ? [{ start: new Date(Date.now() - 600_000).toISOString(), end: new Date(Date.now() + 600_000).toISOString(), title }] : [] });
  it('finds the league channel, the network carrying a game, and a sports channel airing the league', () => {
    const chans = [ch('1', 'NBA TV'), ch('2', 'ESPN'), ch('3', 'Cartoon Network', 'Teen Titans'), ch('4', 'Fox Sports 1', 'NBA Countdown'), ch('5', 'ABC News')];
    const r = channelsForLeague(leagueById('nba')!, chans, ['ESPN, ABC'], Date.now());
    const ids = r.map((x) => x.c.id);
    expect(ids).toContain('1');
    expect(ids).toContain('2');
    expect(ids).toContain('4');
    expect(ids).not.toContain('3');
    expect(ids[0]).toBe('2'); // the game's network first
  });
  it('a general network or a news channel is not an NBA channel just because its name has "abc", "nbc" or "espn"', () => {
    const chans = [ch('1', 'NBA TV'), ch('2', 'ABC News'), ch('3', 'MSNBC'), ch('4', 'CNBC'), ch('5', 'TNT'), ch('6', 'ESPN', 'SportsCenter'), ch('7', 'ESPN Deportes'), ch('8', 'NBC Sports', 'Premier League Live')];
    const ids = channelsForLeague(leagueById('nba')!, chans, [], Date.now()).map((x) => x.c.id);
    expect(ids).toEqual(['1']);
    // with an NBA game on ESPN / TNT today those networks (not ESPN Deportes / ABC News) are listed
    const withGame = channelsForLeague(leagueById('nba')!, chans, ['ESPN', 'TNT'], Date.now()).map((x) => x.c.id);
    expect(withGame.sort()).toEqual(['1', '5', '6']);
  });
});

import { capsFromProbe } from '../../shared/quality/caps';
import { buildDeviceProfile } from '../../shared/quality/profile';
describe('iPhone audio', () => {
  it('handhelds get AAC stereo in HLS and never E-AC-3/AC-3; Apple TV / Mac keep surround', () => {
    const phone = buildDeviceProfile({ ...capsFromProbe('apple', { nativeHls: true }), handheld: true });
    for (const t of phone.TranscodingProfiles) expect(t.AudioCodec).toBe('aac');
    expect(phone.TranscodingProfiles[0]!.MaxAudioChannels).toBe('2');
    expect(JSON.stringify(phone.DirectPlayProfiles)).not.toMatch(/eac3|ac3/);
    const mac = buildDeviceProfile(capsFromProbe('apple', { nativeHls: true }));
    expect(mac.TranscodingProfiles[0]!.AudioCodec).toContain('eac3');
  });
});

describe('iPhone video: H.264 only', () => {
  it('a phone with hevc switched off is never offered HEVC in direct play or transcoding', () => {
    const base = capsFromProbe('apple', { nativeHls: true, hevc: true } as never);
    const p = buildDeviceProfile({ ...base, handheld: true, phone: true, video: { ...base.video, hevc: false, hevcMain10: false } });
    const all = [...p.DirectPlayProfiles.map((d) => d.VideoCodec ?? ''), ...p.TranscodingProfiles.map((t) => t.VideoCodec)].join(',');
    expect(all).not.toMatch(/hevc/);
    expect(p.TranscodingProfiles[0]!.Container).toBe('ts');
  });
});

describe('HEVC-only live sources', () => {
  it('hevcOfMaster: true only when every rendition is HEVC', async () => {
    const { hevcOfMaster } = await import('../../server/src/live/streamrank');
    const hevc = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="hvc1.1.6.L120,mp4a.40.2"\na.m3u8\n';
    const mixed = hevc + '#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.4d4028,mp4a.40.2"\nb.m3u8\n';
    expect(hevcOfMaster(hevc, 'https://x/y.m3u8')).toBe(true);
    expect(hevcOfMaster(mixed, 'https://x/y.m3u8')).toBe(false);
    expect(hevcOfMaster('#EXTM3U\n#EXTINF:6,\nseg.ts\n', 'https://x/y.m3u8')).toBe(false);
  });
});

describe('transient failures do not pin a worse source', () => {
  it('retries a failed measurement once and keeps a score of 0 only briefly', async () => {
    let calls = 0;
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nv.m3u8\n';
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n' + [1, 2, 3, 4, 5].map((i) => `#EXTINF:6,\ns${i}.ts`).join('\n') + '\n';
    const f = (async (u: string) => {
      const url = String(u);
      if (url.endsWith('master.m3u8')) { calls++; return calls === 1 ? new Response('', { status: 503 }) : new Response(master, { status: 200 }); }
      if (url.endsWith('v.m3u8')) return new Response(media, { status: 200 });
      return new Response(new Uint8Array(300_000), { status: 200 });
    }) as unknown as typeof fetch;
    const cache = new Map<string, { score: number; at: number }>();
    const t0 = 1_000_000;
    const { scores } = await rankStreams([['https://x.test/master.m3u8', 'https://y.test/other.m3u8']], f, { cache, now: () => t0 });
    expect(scores.get('https://x.test/master.m3u8')).toBeGreaterThan(0);
    // a 0 is re-measured after 20 minutes, a good score is trusted for hours
    cache.set('https://z.test/a', { score: 0, at: t0 - 25 * 60_000 });
    cache.set('https://z.test/b', { score: 900, at: t0 - 25 * 60_000 });
    let seen: string[] = [];
    const spy = (async (u: string) => { seen.push(String(u)); return new Response('', { status: 404 }); }) as unknown as typeof fetch;
    await rankStreams([['https://z.test/a', 'https://z.test/b']], spy, { cache, now: () => t0 });
    expect(seen.some((u) => u === 'https://z.test/a')).toBe(true);
    expect(seen.some((u) => u === 'https://z.test/b')).toBe(false);
  });
});

describe('dominated rungs (a smaller picture claiming more bandwidth than a taller one)', () => {
  // Love Pets, 12 Dec 2026: the 480p rung claims 11.5 Mbit/s beside 1080p at 4.7, so every bandwidth-ranked pick played 480p
  const lovePets = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",FRAME-RATE=25',
    '360.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=11500000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2",FRAME-RATE=25',
    '480.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2700000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",FRAME-RATE=25',
    '720.m3u8',
    '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=4500000,BANDWIDTH=4700000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=25',
    '1080.m3u8',
  ].join('\n');
  const base = 'https://cdn.example/ch/master.m3u8';
  it('drops the 480p rung that out-claims 1080p, keeps the honest ladder', () => {
    const out = pruneDominated(lovePets, base);
    expect(out).not.toContain('480.m3u8');
    expect(out).not.toContain('BANDWIDTH=11500000');
    for (const r of ['360.m3u8', '720.m3u8', '1080.m3u8']) expect(out).toContain(r);
    expect(usableVariants(lovePets, base).map((v) => v.height)).toEqual([360, 720, 1080]);
  });
  it('full screen starts on 1080p, not the 480p rung', () => {
    expect(pickStartVariant(lovePets, base)?.url).toBe('https://cdn.example/ch/1080.m3u8');
  });
  it('a higher frame rate keeps a smaller rung (720p60 beside 1080p30 is a real choice), and codecs are compared only with their own kind', () => {
    const vs = [
      { bw: 6_900_000, height: 720, fps: 59.94, hevc: false },
      { bw: 4_700_000, height: 1080, fps: 29.97, hevc: false },
      { bw: 9_000_000, height: 1080, fps: 29.97, hevc: true },
      { bw: 5_000_000, height: 2160, fps: 29.97, hevc: true },
    ];
    expect([...dominatedRungs(vs)]).toEqual([2]);
  });
  it('a media playlist and an honest master come back untouched', () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\na.ts\n';
    expect(pruneDominated(media, base)).toBe(media);
    const honest = lovePets.replace('BANDWIDTH=11500000', 'BANDWIDTH=1700000');
    expect(pruneDominated(honest, base)).toBe(honest);
  });
});

import { describe, expect, it } from 'vitest';
import { LiveThumbs, ffmpegThumbArgs, isFresh, parseKind, probeFfmpeg, sniff, thumbKey, thumbTtlMs } from '../../server/src/live/livethumb';

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300, 1)]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(300, 2)]);

describe('live thumbnails: pure parts', () => {
  it('kind defaults to a still; only "anim" animates', () => {
    expect(parseKind(undefined)).toBe('still');
    expect(parseKind('anim')).toBe('anim');
    expect(parseKind('gif')).toBe('still');
  });
  it('the key ignores case/whitespace and differs per kind', () => {
    expect(thumbKey(' ESPN ', 'still')).toBe(thumbKey('espn', 'still'));
    expect(thumbKey('espn', 'still')).not.toBe(thumbKey('espn', 'anim'));
  });
  it('an animation lives twice as long as a still', () => {
    expect(thumbTtlMs('anim', 1000)).toBe(2000);
    expect(isFresh({ madeAt: 0, kind: 'still' }, 59_999)).toBe(true);
    expect(isFresh({ madeAt: 0, kind: 'still' }, 60_000)).toBe(false);
    expect(isFresh({ madeAt: 0, kind: 'anim' }, 100_000)).toBe(true);
  });
  it('ffmpeg reads stdin only (no network, no URL) and writes one image kind to stdout', () => {
    const still = ffmpegThumbArgs('still');
    const anim = ffmpegThumbArgs('anim');
    for (const a of [still, anim]) {
      expect(a).toContain('pipe:0');
      expect(a[a.length - 1]).toBe('pipe:1');
      expect(a.join(' ')).not.toMatch(/https?:/);
      expect(a).toContain('-nostdin');
    }
    expect(still).toContain('mjpeg');
    expect(still).toContain('-frames:v');
    expect(anim).toContain('libwebp');
  });
  it('sniffs JPEG and WebP and rejects anything else', () => {
    expect(sniff(jpeg)).toBe('image/jpeg');
    expect(sniff(webp)).toBe('image/webp');
    expect(sniff(Buffer.from('<html>'.repeat(100)))).toBeNull();
    expect(sniff(Buffer.alloc(10))).toBeNull();
  });
  it('a missing binary probes as unavailable', async () => {
    expect(await probeFfmpeg('/nonexistent/ffmpeg-xyz')).toBe(false);
  });
});

function make(over: Partial<ConstructorParameters<typeof LiveThumbs>[0]> = {}) {
  const calls = { run: 0, chunk: 0, maxParallel: 0, parallel: 0 };
  let t = 1_000_000;
  const o = {
    isOffline: () => false,
    fetchChunk: async () => (calls.chunk++, Buffer.from('ts')),
    run: async (args: string[]) => {
      calls.run++;
      calls.parallel++;
      calls.maxParallel = Math.max(calls.maxParallel, calls.parallel);
      await new Promise((r) => setTimeout(r, 5));
      calls.parallel--;
      return args.includes('libwebp') ? webp : jpeg;
    },
    available: async () => true,
    ttlMs: 60_000,
    now: () => t,
    ...over,
  };
  return { th: new LiveThumbs(o), calls, tick: (ms: number) => void (t += ms) };
}

describe('LiveThumbs', () => {
  it('makes a still once, then serves it from the cache until the TTL, then makes a new one', async () => {
    const { th, calls, tick } = make();
    expect((await th.get('ESPN'))?.type).toBe('image/jpeg');
    await th.get('espn');
    expect(calls.run).toBe(1);
    tick(61_000);
    await th.get('espn');
    expect(calls.run).toBe(2);
  });
  it('an animation is a WebP and cached separately from the still', async () => {
    const { th, calls } = make();
    expect((await th.get('espn', 'anim'))?.type).toBe('image/webp');
    await th.get('espn', 'still');
    expect(calls.run).toBe(2);
  });
  it('never runs ffmpeg (or even fetches a chunk) for an offline channel, and hides a cached picture once it goes offline', async () => {
    let off = true;
    const { th, calls } = make({ isOffline: () => off });
    expect(await th.get('espn')).toBeNull();
    expect(calls.run + calls.chunk).toBe(0);
    off = false;
    expect(await th.get('espn')).not.toBeNull();
    off = true;
    expect(await th.get('espn')).toBeNull();
    expect(calls.run).toBe(1);
  });
  it('runs at most `concurrency` ffmpegs at once and shares an in-flight job between identical requests', async () => {
    const { th, calls } = make({ concurrency: 2 });
    const names = ['a', 'b', 'c', 'd', 'e'];
    await Promise.all([...names, ...names].map((n) => th.get(n)));
    expect(calls.run).toBe(5);
    expect(calls.maxParallel).toBeLessThanOrEqual(2);
    const one = make();
    await Promise.all([one.th.get('x'), one.th.get('x'), one.th.get('x')]);
    expect(one.calls.run).toBe(1);
  });
  it('default concurrency is one', async () => {
    const { th, calls } = make();
    await Promise.all(['a', 'b', 'c'].map((n) => th.get(n)));
    expect(calls.maxParallel).toBe(1);
  });
  it('without ffmpeg: null, no run, and the probe happens once', async () => {
    let probes = 0;
    const { th, calls } = make({ available: async () => (probes++, false) });
    expect(await th.get('a')).toBeNull();
    expect(await th.get('b')).toBeNull();
    expect(calls.run + calls.chunk).toBe(0);
    expect(probes).toBe(1);
  });
  it('a failure (no stream, bad output, ffmpeg error) is remembered for a while, then retried', async () => {
    let bad = true;
    const { th, calls, tick } = make({ negativeMs: 120_000, run: async () => (bad ? Buffer.from('nope'.repeat(100)) : jpeg) });
    expect(await th.get('a')).toBeNull();
    expect(await th.get('a')).toBeNull();
    expect(calls.chunk).toBe(1);
    bad = false;
    tick(121_000);
    expect(await th.get('a')).not.toBeNull();
    const none = make({ fetchChunk: async () => undefined });
    expect(await none.th.get('a')).toBeNull();
    expect(none.calls.run).toBe(0);
  });
  it('bounds the cache', async () => {
    const { th } = make({ maxEntries: 3 });
    for (const n of 'abcde') await th.get(n);
    expect(th.size).toBe(3);
  });
  it('rejects empty and oversized names', async () => {
    const { th, calls } = make();
    expect(await th.get('  ')).toBeNull();
    expect(await th.get('x'.repeat(200))).toBeNull();
    expect(calls.run).toBe(0);
  });
});

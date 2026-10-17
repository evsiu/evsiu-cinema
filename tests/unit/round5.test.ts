// Round 5 units: admin 2FA (RFC 6238 vectors), secret box, rate limits, real client IP, the avatar set, the guide
// grid maths + sports links, the RAM head store, and the start-path simulator + its planner wiring.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { AVATARS, avatarById, avatarSvg, defaultAvatarFor } from '../../shared/avatars';
import { guideWindow, linkSportsToGuide, moveFocus, programBox, programIndexAt, programsBetween, visibleRows } from '../../shared/live/guide';
import { planStart } from '../../shared/quality/smartstart';
import { CLASSES, LINES, Rng, contentTrace, headBytesFor, quantile, runCell, simulatePlay, startConns, usenetIngestMbps } from '../../shared/sim/startpath';
import type { LiveChannel, LiveProgram, SportsEvent } from '../../shared/types';
import { HeadStore, PlaybackInfoCache, parseRange } from '../../server/src/headstore';
import { RateLimiter, clientIp, inCidr, networkOf } from '../../server/src/ratelimit';
import { SecretBox, base32Decode, base32Encode, hotp, totp, verifyTotp } from '../../server/src/totp';

describe('admin 2FA: TOTP', () => {
  const secret = Buffer.from('12345678901234567890');
  it('RFC 6238 test vectors (SHA-1, last 6 digits)', () => {
    expect(totp(secret, 59_000)).toBe('287082');
    expect(totp(secret, 1_111_111_109_000)).toBe('081804');
    expect(totp(secret, 1_234_567_890_000)).toBe('005924');
    expect(hotp(secret, 0)).toBe('755224'); // RFC 4226
  });
  it('accepts ±1 step of clock drift, rejects anything else', () => {
    const t = 1_700_000_000_000;
    expect(verifyTotp(secret, totp(secret, t - 30_000), t)).not.toBeNull();
    expect(verifyTotp(secret, totp(secret, t + 30_000), t)).not.toBeNull();
    expect(verifyTotp(secret, totp(secret, t - 90_000), t)).toBeNull();
    expect(verifyTotp(secret, 'abc123', t)).toBeNull();
  });
  it('base32 round trip; secrets sealed with AES-GCM (tamper → throws)', () => {
    const s = Buffer.from('any secret bytes!');
    expect(base32Decode(base32Encode(s))).toEqual(s);
    const box = new SecretBox(Buffer.alloc(32, 7));
    const sealed = box.seal(s);
    expect(box.open(sealed)).toEqual(s);
    expect(() => new SecretBox(Buffer.alloc(32, 8)).open(sealed)).toThrow();
  });
});

describe('rate limits and the real client IP', () => {
  it('token bucket per class and caller', () => {
    let now = 0;
    const r = new RateLimiter({ x: { perMinute: 60, burst: 3 } }, () => now);
    expect([r.take('x', 'a'), r.take('x', 'a'), r.take('x', 'a')]).toEqual([0, 0, 0]);
    expect(r.take('x', 'a')).toBeGreaterThan(0);
    expect(r.take('x', 'b')).toBe(0);
    now += 1000;
    expect(r.take('x', 'a')).toBe(0);
  });
  it('CIDR matching (v4, v6, v4-mapped)', () => {
    expect(inCidr('172.18.0.4', '172.16.0.0/12')).toBe(true);
    expect(inCidr('::ffff:172.18.0.4', '172.16.0.0/12')).toBe(true);
    expect(inCidr('100.101.2.3', '100.64.0.0/10')).toBe(true);
    expect(inCidr('fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::/48')).toBe(true);
    expect(inCidr('8.8.8.8', '10.0.0.0/8')).toBe(false);
  });
  it('CF-Connecting-IP / X-Forwarded-For are believed only from trusted proxies (the NPM real_ip fix, BFF side)', () => {
    const trusted = ['127.0.0.0/8', '172.16.0.0/12'];
    expect(clientIp('172.18.0.4', { 'cf-connecting-ip': '203.0.113.9' }, trusted)).toBe('203.0.113.9');
    expect(clientIp('172.18.0.4', { 'x-forwarded-for': '203.0.113.9, 172.18.0.2' }, trusted)).toBe('203.0.113.9');
    expect(clientIp('198.51.100.7', { 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '1.2.3.4' }, trusted)).toBe('198.51.100.7');
    expect(networkOf('192.168.1.20', ['192.168.0.0/16'])).toBe('lan');
    expect(networkOf('100.88.1.2', ['192.168.0.0/16'])).toBe('tailscale');
    expect(networkOf('203.0.113.9', ['192.168.0.0/16'])).toBe('internet');
  });
});

describe('avatars: 28 original art-glass tiles', () => {
  it('28 distinct ids and names; defaults are deterministic', () => {
    expect(AVATARS).toHaveLength(28);
    expect(new Set(AVATARS.map((a) => a.id)).size).toBe(28);
    expect(new Set(AVATARS.map((a) => a.name)).size).toBe(28);
    expect(defaultAvatarFor('Mia')).toBe(defaultAvatarFor('Mia'));
    expect(avatarById('crane-day')?.id).toBe('crane');
  });
  it('every tile is self-contained SVG (no scripts, no external refs, unique gradient ids per instance) in both palettes', () => {
    for (const a of AVATARS)
      for (const theme of ['night', 'day'] as const) {
        const svg = avatarSvg(a.id, { theme, uid: `t-${a.id}` });
        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(svg).not.toMatch(/<script|href=|url\(http|on\w+=/i);
        const ids = [...svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
        expect(ids.every((id) => id.startsWith(`t-${a.id}`))).toBe(true);
        expect(new Set(ids).size).toBe(ids.length);
        expect(svg.length).toBeLessThan(9000);
        // well-formed XML (the app loads tiles as data: URL images, where a stray "&" breaks the whole tile)
        expect(svg).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/);
        expect(svg.match(/</g)!.length).toBe(svg.match(/>/g)!.length);
      }
  });
  it('renders to PNG for the Jellyfin user image', async () => {
    const { default: sharp } = await import('sharp');
    const png = await sharp(Buffer.from(avatarSvg('saguaro', { size: 256 }))).png().toBuffer();
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([256, 256]);
  });
});

describe('guide grid maths', () => {
  const T = Date.UTC(2026, 9, 13, 19, 10);
  const slot = 1800_000;
  const p = (id: string, a: number, b: number, x: Partial<LiveProgram> = {}): LiveProgram => ({ id, title: id, start: new Date(a).toISOString(), end: new Date(b).toISOString(), ...x });
  const base = Math.floor(T / slot) * slot;
  const ch = (id: string, progs: LiveProgram[]): LiveChannel => ({ id, number: id, name: id, logoSeed: id, programs: progs });
  const channels = [
    ch('a', [p('a1', base - slot, base + slot), p('a2', base + slot, base + 3 * slot), p('a3', base + 3 * slot, base + 4 * slot)]),
    ch('b', [p('b1', base - 2 * slot, base), p('b2', base, base + slot), p('b3', base + slot, base + 2 * slot)]),
  ];
  it('window starts half an hour before the current half hour', () => {
    expect(guideWindow(T, 24)).toEqual({ start: base - slot, end: base - slot + 24 * 3600_000 });
  });
  it('binary searches: programme at a time, programmes in a range', () => {
    expect(programIndexAt(channels[0].programs, T)).toBe(0);
    expect(programIndexAt(channels[0].programs, base + 2 * slot)).toBe(1);
    expect(programIndexAt(channels[0].programs, base + 9 * slot)).toBe(-1);
    expect(programsBetween(channels[1].programs, base, base + slot).map((x) => x.id)).toEqual(['b2']);
  });
  it('D-pad: right/left by programme, up/down keep the time anchor, null at the edges', () => {
    const win = guideWindow(T, 24);
    let f = { row: 0, t: T };
    f = moveFocus(f, 'right', channels, win)!;
    expect(programIndexAt(channels[0].programs, f.t)).toBe(1);
    f = moveFocus(f, 'down', channels, win)!;
    expect(channels[1].programs[programIndexAt(channels[1].programs, f.t)].id).toBe('b3');
    expect(moveFocus(f, 'down', channels, win)).toBeNull();
    expect(moveFocus({ row: 0, t: T }, 'up', channels, win)).toBeNull();
    expect(moveFocus({ row: 1, t: base + 10 }, 'left', channels, win)).toEqual({ row: 1, t: win.start });
  });
  it('virtualisation: rows in view plus overscan; programme boxes clipped to the window', () => {
    expect(visibleRows(0, 720, 90, 40)).toEqual({ first: 0, last: 11 });
    expect(visibleRows(900, 720, 90, 40)).toEqual({ first: 7, last: 21 });
    expect(programBox(channels[0].programs[0], base, base + 4 * slot, 240)).toEqual({ x: 0, w: 240 });
  });
  it('Sportarr events link to the channel airing them (words + time), replays never do', () => {
    const sports = ch('race', [p('r1', T - slot, T + 4 * slot, { title: 'Night Race · Harbour Circuit', isSports: true })]);
    const news = ch('news', [p('n1', T - slot, T + slot, { title: 'Harbour Headlines', isNews: true })]);
    const evs: SportsEvent[] = [
      { id: 'e1', league: 'Continental Racing Series', title: 'Night Race · Harbour Circuit', startsAt: new Date(T - 600_000).toISOString(), status: 'live', art: { kind: 'proc', seed: 'x', label: 'x', variant: 'still' }, availability: { state: 'ready' } },
      { id: 'e2', league: 'Continental Racing Series', title: 'Night Race · Qualifying', startsAt: new Date(T - 86_400_000).toISOString(), status: 'replay', art: { kind: 'proc', seed: 'x', label: 'x', variant: 'still' }, availability: { state: 'ready' } },
    ];
    const out = linkSportsToGuide(evs, [news, sports], T);
    expect(out[0].channel).toMatchObject({ id: 'race', live: true, programId: 'r1' });
    expect(out[1].channel).toBeUndefined();
  });
});

describe('RAM head store', () => {
  const mkFile = (bytes: number) => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-remote-'));
    const f = join(dir, 'film.mkv');
    const buf = Buffer.alloc(bytes);
    for (let i = 0; i < bytes; i++) buf[i] = (i * 31 + 7) & 255;
    writeFileSync(f, buf);
    return { f, buf };
  };
  const store = (maxBytes: number) => new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes, headSec: 45, tailBytes: 1024 * 1024 }, { localPath: async (p) => p });
  const collect = async (r: Readable) => {
    const parts: Buffer[] = [];
    for await (const c of r) parts.push(c as Buffer);
    return Buffer.concat(parts);
  };
  it('sizes: 45 s at the peak (1.6 × average when unknown), 32 MB tail, never overlapping', () => {
    const h = store(1e12);
    expect(h.sizeFor({ sizeBytes: 90e9, avgMbps: 70.6, peakMbps: 100 }).headBytes).toBe(headBytesFor(100));
    expect(h.sizeFor({ sizeBytes: 90e9, avgMbps: 70.6, peakMbps: 100 }).headBytes).toBe(562_500_000);
    expect(h.sizeFor({ sizeBytes: 5_000_000, avgMbps: 8 }).tailBytes).toBe(0);
  });
  it('fills tail + head from the mount; serves a range from RAM and splices the rest from upstream', async () => {
    const { f, buf } = mkFile(12 * 1024 * 1024);
    const h = store(1e9);
    const e = await h.ensure({ path: f, sizeBytes: buf.length, durationSec: 60, avgMbps: 1, peakMbps: 1, reason: 'focus', container: 'mkv' });
    const ready = await h.whenReady(e!.id);
    expect(ready?.state).toBe('ready');
    expect(ready!.headBytes).toBe(headBytesFor(1));
    const upstreamCalls: [number, number][] = [];
    const up = async (from: number, to: number) => {
      upstreamCalls.push([from, to]);
      return Readable.from([buf.subarray(from, to + 1)]);
    };
    const r = parseRange('bytes=0-', buf.length)!;
    const s = h.serve(ready!, r, up)!;
    expect(s.fromRam).toBe(ready!.headBytes);
    expect((await collect(s.body)).equals(buf)).toBe(true);
    expect(upstreamCalls).toEqual([[ready!.headBytes, buf.length - 1]]);
    const t = h.serve(ready!, parseRange(`bytes=${buf.length - 1000}-`, buf.length)!, up)!;
    expect((await collect(t.body)).equals(buf.subarray(buf.length - 1000))).toBe(true);
    expect(h.serve(ready!, { start: 8 * 1024 * 1024, end: 9 * 1024 * 1024 }, up)).toBeNull();
    expect(h.lookup(f, buf.length)?.hits).toBe(1);
  });
  it('LRU by score: over budget, the lowest score × recency goes first; "playing" is never evicted', async () => {
    const a = mkFile(3 * 1024 * 1024);
    const b = mkFile(3 * 1024 * 1024);
    const c = mkFile(3 * 1024 * 1024);
    const h = store(7 * 1024 * 1024);
    await h.consider([
      { path: a.f, sizeBytes: a.buf.length, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'continue' },
      { path: b.f, sizeBytes: b.buf.length, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'mylist' },
    ]);
    await h.consider([
      { path: a.f, sizeBytes: a.buf.length, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'continue' },
      { path: b.f, sizeBytes: b.buf.length, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'mylist' },
      { path: c.f, sizeBytes: c.buf.length, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'playing' },
    ]);
    const titles = h.list().map((e) => e.path);
    expect(titles).toContain(a.f);
    expect(titles).toContain(c.f);
    expect(titles).not.toContain(b.f);
    expect(h.usedBytes).toBeLessThanOrEqual(7 * 1024 * 1024);
  });
  it('range parsing; PlaybackInfo cache TTL + LRU', () => {
    expect(parseRange('bytes=100-', 1000)).toEqual({ start: 100, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=5-2', 1000)).toBeNull();
    let now = 0;
    const c = new PlaybackInfoCache<number>(1000, 2, () => now);
    c.set('a', 1);
    c.set('b', 2);
    c.get('a');
    c.set('c', 3);
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe(1);
    now = 5000;
    expect(c.get('a')).toBeUndefined();
  });
});

describe('start-path simulator', () => {
  const cls = (id: string) => CLASSES.find((c) => c.id === id)!;
  it('deterministic for a seed; traces keep the class average and never exceed its peak', () => {
    const a = simulatePlay({ cls: cls('imax4k'), state: 'cold', line: LINES[0], seed: 3 });
    const b = simulatePlay({ cls: cls('imax4k'), state: 'cold', line: LINES[0], seed: 3 });
    expect(a).toEqual(b);
    const t = contentTrace(cls('imax4k'), new Rng(9));
    const avg = t.reduce((x, y) => x + y, 0) / t.length;
    expect(avg).toBeGreaterThan(cls('imax4k').avgMbps * 0.97);
    expect(Math.max(...t)).toBeLessThanOrEqual(100 + 1e-9);
  });
  it('targets: RAM-warm ≤ 1 s on the LAN for every class; cold WEB-DL ≤ 3 s on the median line (p95)', () => {
    for (const c of CLASSES) expect(runCell({ cls: c, state: 'ram', line: LINES[0], conns: 20, runs: 40, full: false }).ttffP95).toBeLessThan(1000);
    for (const id of ['webdl1080', 'webdl4k']) expect(runCell({ cls: cls(id), state: 'cold', line: LINES[0], conns: 20, runs: 40, full: false }).ttffP95).toBeLessThan(3000);
  });
  it('warm is never slower than cold; RAM never slower than NVMe (same seeds)', () => {
    for (const c of CLASSES) {
      const cold = runCell({ cls: c, state: 'cold', line: LINES[0], conns: 20, runs: 30, full: false });
      const nvme = runCell({ cls: c, state: 'nvme', line: LINES[0], conns: 20, runs: 30, full: false });
      const ram = runCell({ cls: c, state: 'ram', line: LINES[0], conns: 20, runs: 30, full: false });
      expect(nvme.ttffP50).toBeLessThan(cold.ttffP50);
      expect(ram.ttffP50).toBeLessThanOrEqual(nvme.ttffP50);
    }
  });
  it('a 4K IMAX remux cannot stream on the evening p10 line without hours of pre-warm, and plays clean on the median line', () => {
    const evening = runCell({ cls: cls('imax4k'), state: 'ram', line: LINES[1], conns: 20, runs: 10, full: true });
    expect(evening.stallPct).toBe(100);
    const median = runCell({ cls: cls('imax4k'), state: 'cold', line: LINES[0], conns: 20, runs: 10, full: true });
    expect(median.stallPct).toBe(0);
  });
  it('adaptive start: only the articles the line can carry are in flight before the first frame — faster cold starts on a thin line', () => {
    expect(startConns(22)).toBeLessThanOrEqual(3);
    expect(startConns(223)).toBeGreaterThan(startConns(22));
    expect(startConns(223, { conns: 4 })).toBe(4);
    const [cls] = CLASSES;
    const evening = LINES[1];
    const ad = runCell({ cls, state: 'cold', line: evening, conns: 20, runs: 12, full: false });
    const wide = runCell({ cls, state: 'cold', line: evening, conns: 20, runs: 12, full: false, usenet: { adaptiveStart: false } });
    expect(ad.ttffP50).toBeLessThan(wide.ttffP50 * 0.6);
  });

  it('Usenet ingest: more connections help until the line is the limit', () => {
    expect(usenetIngestMbps(1000, { conns: 10 })).toBeLessThan(usenetIngestMbps(1000, { conns: 50 }));
    expect(usenetIngestMbps(22, { conns: 50 })).toBeCloseTo(22, 0);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });
  it('planner: bytes already local (RAM head) shorten the head start an ingest-limited plan needs', () => {
    const bins = new Array(300).fill(40);
    const base = { rIngest: 22, bins, binSec: 2, avgMbps: 40, durationSec: 600 };
    const without = planStart(base);
    const withHead = planStart({ ...base, localBytes: headBytesFor(40) });
    expect(withHead.waitSec).toBeLessThan(without.waitSec);
    expect(without.waitSec - withHead.waitSec).toBeGreaterThan(40);
  });
});

it('the microbenchmark result (if present) has both tiers', () => {
  try {
    const r = JSON.parse(readFileSync(new URL('../../bench-results/headbench.json', import.meta.url), 'utf8')) as { ram: { gbps: number }; diskCold: { gbps: number } };
    expect(r.ram.gbps).toBeGreaterThan(0);
    expect(r.diskCold.gbps).toBeGreaterThan(0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
});

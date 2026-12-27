// The gains of the 27 Dec 2026 speed pass, one by one: what a slower app would undo first.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageCache, resolveImage } from '../../server/src/images/images';
import { compare, WHOLE_WALK } from '../../scripts/speed-gate-rules.mjs';

const cfg = { tmdbImageBase: 'http://t/t/p', jellyfinUrl: 'http://jf' };

describe('pictures', () => {
  it('a small copy is made from a small source, still at least twice as wide; a big one from the original', () => {
    expect(resolveImage('tmdb:original:/a.jpg', cfg, 96)!.url).toMatch(/\/w(1(9[2-9]|\d{3})|[2-9]\d{2})\/a\.jpg$/);
    expect(resolveImage('tmdb:original:/a.jpg', cfg, 640)!.url).toBe('http://t/t/p/w1280/a.jpg');
    expect(resolveImage('tmdb:original:/a.jpg', cfg, 1600)!.url).toBe('http://t/t/p/original/a.jpg');
    expect(resolveImage('tmdb:original:/a.jpg', cfg)!.url).toBe('http://t/t/p/original/a.jpg');
    expect(resolveImage('tmdb:original:/a.svg', cfg, 96)!.url).toBe('http://t/t/p/original/a.svg');
  });

  it('away from home a big picture waits for its small copy; at home the original goes out at once', async () => {
    const noise = Buffer.alloc(1600 * 900 * 3).map((_, i) => (i * 7919) % 251);
    const big = await sharp(noise, { raw: { width: 1600, height: 900, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    expect(big.length).toBeGreaterThan(200_000);
    const make = () => new ImageCache({ ...cfg, cacheDir: mkdtempSync(join(tmpdir(), 'img-')) } as never, (async () => new Response(new Uint8Array(big), { headers: { 'content-type': 'image/jpeg' } })) as never);
    const home = await make().get('tmdb:original:/a.jpg', { w: 1600, format: 'webp' });
    expect(home).toMatchObject({ passthrough: true });
    const away = await make().get('tmdb:original:/a.jpg', { w: 1600, format: 'webp', away: true });
    expect(away).not.toHaveProperty('failed');
    expect((away as { passthrough?: boolean }).passthrough).toBeFalsy();
    expect((away as { body: Buffer }).body.length).toBeLessThan(big.length);
  });

  it('an upright phone’s hero is asked for as the 2:3 poster it is', async () => {
    vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844, devicePixelRatio: 3 });
    const { measureWidth } = await import('../../web/src/art/sizes');
    const slot = (poster: boolean) => ({ offsetWidth: 390, offsetHeight: 640, getBoundingClientRect: () => ({ width: 390, height: 640 }), closest: (s: string) => (s.includes('.hero-art') || (poster && s === '.hero-poster') ? {} : null) }) as unknown as HTMLElement;
    expect(measureWidth(slot(true))).toBeLessThanOrEqual(1600);
    expect(measureWidth(slot(false))).toBe(3840);
    vi.unstubAllGlobals();
  });
});

describe('the line', () => {
  const entries = (mbps: number) => Array.from({ length: 4 }, (_, i) => ({ transferSize: 100_000, responseStart: i * 1000, responseEnd: i * 1000 + 1000 })).map((e) => ({ ...e, responseStart: (e.responseStart * 0.8) / mbps, responseEnd: (e.responseEnd * 0.8) / mbps }));
  afterEach(() => vi.restoreAllMocks());
  it('is known to be slow from the files that already came', async () => {
    const { linkSampler } = await import('../../web/src/data/link');
    const Sampler = linkSampler.constructor as new () => typeof linkSampler;
    const spy = vi.spyOn(performance, 'getEntriesByType');
    spy.mockReturnValue(entries(5) as never);
    expect(new Sampler().slow).toBe(true);
    spy.mockReturnValue(entries(80) as never);
    expect(new Sampler().slow).toBe(false);
    spy.mockReturnValue([]);
    expect(new Sampler().slow).toBe(false);
  });
});

describe('answers read ahead of their page', () => {
  let asked: string[] = [];
  beforeEach(() => {
    asked = [];
    const m = new Map<string, string>();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined, hidden: false });
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    vi.stubGlobal('location', { href: 'http://tv.local/', origin: 'http://tv.local' });
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return url.includes('/api/sports/') ? new Response('{"error":"down"}', { status: 502, headers: { 'content-type': 'application/json' } }) : new Response('{"id":"x","rows":[],"items":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  type Call = (path: string, init?: object) => Promise<unknown>;
  const source = async () => {
    const { LiveSource } = await import('../../web/src/data/live/LiveSource');
    const s = new LiveSource('');
    return { s, call: ((p, i) => (s as unknown as { call: Call }).call(p, i)) as Call };
  };
  const asks = (p: string) => asked.filter((u) => u.includes(p)).length;

  it('the page’s own read is the one already under way, once', async () => {
    const { s, call } = await source();
    s.ahead(() => void call('/api/person/1'));
    await call('/api/person/1');
    expect(asks('/api/person/1')).toBe(1);
    await call('/api/person/1');
    expect(asks('/api/person/1')).toBe(2);
  });
  it('a change in between throws it away', async () => {
    const { s, call } = await source();
    s.ahead(() => void call('/api/person/1'));
    await call('/api/mylist', { method: 'POST' });
    await call('/api/person/1');
    expect(asks('/api/person/1')).toBe(2);
  });
  it('a sports source that is down is said within a second, not after ten', async () => {
    const { call } = await source();
    const t = Date.now();
    await expect(call('/api/sports/team/nba/1')).rejects.toThrow();
    expect(Date.now() - t).toBeLessThan(1500);
    expect(asks('/api/sports/team')).toBe(2);
  });
});

describe('the speed check on every change (scripts/speed-gate.mjs)', () => {
  const runs = (seen: number[], more = {}) => seen.map((s) => ({ seen: s, settled: s + 300, work: 1000, requests: 20, kb: 500, ...more }));
  it('lets the usual wobble through', () => {
    expect(compare({ Movies: runs([300, 340, 310]) }, { Movies: runs([330, 345, 290]) })).toEqual([]);
  });
  it('catches the slowdown of 12 Dec 2026 (a title from 40 to 104 ms)', () => {
    expect(compare({ title: runs([40, 42, 39]) }, { title: runs([104, 101, 108]) }).map((s) => s.what)).toContain('time to the page');
  });
  it('catches more to download, and a press that stopped working', () => {
    expect(compare({ [WHOLE_WALK]: runs([0], { kb: 12_380 }) }, { [WHOLE_WALK]: runs([0], { kb: 22_860 }) }).map((s) => s.what)).toEqual(['download']);
    expect(compare({ Live: runs([200]) }, { Live: [{ fail: 'Timeout' }] })[0]).toMatchObject({ step: 'Live', what: 'the press itself' });
  });
  it('one slow run among fast ones is the machine, not the change', () => {
    expect(compare({ Live: runs([200, 205, 210]) }, { Live: runs([900, 206, 700]) })).toEqual([]);
  });
});

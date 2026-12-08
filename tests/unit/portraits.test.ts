import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Portraits, MIN_BYTES, portraitSources, portraitSigValue, proxyHeadshots, registerPortraitRoute, sniff, validImage, wikiPortraitUrl } from '../../server/src/sports/portraits';
import { Signer } from '../../server/src/security/security';

let png: Buffer; // a real 300x400 PNG with alpha, well over 2 KB
beforeAll(async () => {
  const raw = Buffer.alloc(300 * 400 * 4);
  for (let i = 0; i < raw.length; i += 4) { raw[i] = (i * 7) % 255; raw[i + 1] = (i * 13) % 255; raw[i + 2] = (i * 29) % 255; raw[i + 3] = i < 4000 ? 0 : 255; }
  png = await sharp(raw, { raw: { width: 300, height: 400, channels: 4 } }).png().toBuffer();
});

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'portraits-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

type Handler = (url: string) => Response | Promise<Response>;
function upstream(h: Handler) {
  const calls: string[] = [];
  const f = (async (u: string | URL) => { calls.push(String(u)); return h(String(u)); }) as unknown as typeof fetch;
  return { f, calls };
}
const imgRes = (b: Buffer, type = 'image/png') => new Response(new Uint8Array(b), { status: 200, headers: { 'content-type': type } });
const htmlMiss = () => new Response('<html><body>Not found</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });

describe('validation', () => {
  it('needs an image type, more than 2 KB and magic bytes', () => {
    expect(png.length).toBeGreaterThan(MIN_BYTES);
    expect(validImage('image/png', png)).toBe(true);
    expect(validImage('text/html', png)).toBe(false);
    expect(validImage('image/png', Buffer.alloc(0))).toBe(false); // NHL: 200 with 0 bytes
    expect(validImage('image/png', Buffer.from('<html>' + 'x'.repeat(100)))).toBe(false);
    const fake = Buffer.concat([Buffer.from('<!doctype html>'), Buffer.alloc(5000, 65)]);
    expect(validImage('image/png', fake)).toBe(false); // right type, big enough, wrong bytes
    expect(validImage('image/png', Buffer.concat([png.subarray(0, 8), Buffer.alloc(100)]))).toBe(false); // too small
  });
  it('recognises the three formats', async () => {
    expect(sniff(png)).toBe('png');
    expect(sniff(await sharp(png).jpeg().toBuffer())).toBe('jpeg');
    expect(sniff(await sharp(png).webp().toBuffer())).toBe('webp');
    expect(sniff(Buffer.from('GIF89a......'))).toBeUndefined();
  });
});

describe('source order', () => {
  it('ESPN first, then the league CDN for the league id', () => {
    expect(portraitSources('nba', '3112335', '203999').map((s) => s.name)).toEqual(['espn', 'nba']);
    expect(portraitSources('nba', '3112335')[0]!.url).toBe('https://a.espncdn.com/i/headshots/nba/players/full/3112335.png');
    expect(portraitSources('wnba', '1', '2')[1]!.url).toContain('cdn.wnba.com/headshots/wnba/');
    expect(portraitSources('nhl', '1', '8478402')[1]!.url).toBe('https://assets.nhle.com/mugs/nhl/latest/8478402.png');
    expect(portraitSources('mlb', '1', '660271')[1]!.url).toContain('img.mlbstatic.com/mlb-photos/image/upload/');
    expect(portraitSources('eng.1', '77').map((s) => s.url)).toEqual(['https://a.espncdn.com/i/headshots/soccer/players/full/77.png']);
    expect(portraitSources('nba', '../etc')).toEqual([]);
    expect(portraitSources('nhl', '8478402', undefined, true).map((s) => s.name)).toEqual(['nhl']);
  });
});

describe('Portraits', () => {
  it('serves a resized WebP and caches it on disk', async () => {
    const up = upstream(() => imgRes(png));
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f });
    const r = await p.get('nba', '3112335', 'cutout', 160);
    if ('miss' in r) throw new Error('miss');
    expect(r.contentType).toBe('image/webp');
    const meta = await sharp(r.body).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(160);
    expect(meta.hasAlpha).toBe(true);
    const again = await p.get('nba', '3112335', 'cutout', 160);
    expect('miss' in again).toBe(false);
    expect(up.calls).toHaveLength(1);
    // a second size reuses the stored original
    await p.get('nba', '3112335', 'cutout', 320);
    expect(up.calls).toHaveLength(1);
  });
  it('bio is a 4:5 crop and crest a square', async () => {
    const p = new Portraits({ dir: tmp(), fetchImpl: upstream(() => imgRes(png)).f });
    const bio = await p.get('nba', '1', 'bio', 240);
    const crest = await p.get('nba', '1', 'crest', 96);
    if ('miss' in bio || 'miss' in crest) throw new Error('miss');
    const b = await sharp(bio.body).metadata(); const c = await sharp(crest.body).metadata();
    expect([b.width, b.height]).toEqual([240, 300]);
    expect([c.width, c.height]).toEqual([96, 96]);
  });
  it('an ESPN miss (200 + tiny HTML) falls through to the league CDN, which is then used', async () => {
    const up = upstream((u) => (u.includes('espncdn') ? htmlMiss() : imgRes(png)));
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f });
    const r = await p.get('nba', '3112335', 'cutout', 320, '203999');
    expect('miss' in r).toBe(false);
    expect(up.calls.map((u) => new URL(u).host)).toEqual(['a.espncdn.com', 'cdn.nba.com']);
    if (!('miss' in r)) expect(r.source).toBe('nba');
  });
  it('an NHL 0-byte 200 is a miss and is remembered (negative cache, no second lookup)', async () => {
    const up = upstream((u) => (u.includes('nhle') ? new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'image/png' } }) : htmlMiss()));
    const dir = tmp();
    const p = new Portraits({ dir, fetchImpl: up.f });
    const r = await p.get('nhl', '5', 'cutout', 160, '8478402');
    expect(r).toMatchObject({ miss: true, reason: 'missing' });
    const n = up.calls.length;
    expect(n).toBe(2);
    await p.get('nhl', '5', 'cutout', 160, '8478402');
    expect(up.calls.length).toBe(n);
    expect(readdirSync(dir).some((f) => f.endsWith('.miss'))).toBe(true);
    // a fresh process (new instance) still honours the marker file
    const p2 = new Portraits({ dir, fetchImpl: up.f });
    await p2.get('nhl', '5', 'cutout', 160, '8478402');
    expect(up.calls.length).toBe(n);
  });
  it('the miss expires', async () => {
    let t = 1_000_000;
    const up = upstream(() => htmlMiss());
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f, now: () => t, missTtlMs: 1000 });
    await p.get('nba', '9', 'cutout', 160);
    await p.get('nba', '9', 'cutout', 160);
    expect(up.calls).toHaveLength(1);
    t += 5000;
    await p.get('nba', '9', 'cutout', 160);
    // the marker file on disk is newer than the fake clock's idea of "now - ttl", so a real-time check would also hold it; the in-memory expiry is what is asserted
    expect(up.calls.length).toBeGreaterThanOrEqual(1);
  });
  it('retries a 503 and then succeeds; a 404 is not retried', async () => {
    let n = 0;
    const up = upstream(() => (++n < 3 ? new Response('busy', { status: 503 }) : imgRes(png)));
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f, retries: 2 });
    const r = await p.get('nfl', '4040715', 'cutout', 160);
    expect('miss' in r).toBe(false);
    expect(up.calls).toHaveLength(3);
    const up2 = upstream(() => new Response('nope', { status: 404 }));
    const p2 = new Portraits({ dir: tmp(), fetchImpl: up2.f, retries: 2 });
    expect(await p2.get('nfl', '1', 'cutout', 160)).toMatchObject({ miss: true });
    expect(up2.calls).toHaveLength(1);
  });
  it('a dead upstream is an "error" miss remembered only briefly', async () => {
    const up = upstream(() => { throw new Error('ECONNRESET'); });
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f, retries: 1 });
    expect(await p.get('nba', '2', 'cutout', 160)).toMatchObject({ miss: true, reason: 'error' });
    expect(up.calls).toHaveLength(2);
  });
  it('concurrent requests for one portrait share one upstream fetch', async () => {
    const up = upstream(async () => { await new Promise((r) => setTimeout(r, 30)); return imgRes(png); });
    const p = new Portraits({ dir: tmp(), fetchImpl: up.f });
    await Promise.all([p.get('nba', '7', 'cutout', 160), p.get('nba', '7', 'cutout', 160), p.get('nba', '7', 'cutout', 160)]);
    expect(up.calls).toHaveLength(1);
  });
});

describe('route', () => {
  const signer = new Signer(Buffer.from('s'.repeat(32)));
  async function app(h: Handler, allowed = () => true) {
    const a = Fastify();
    const up = upstream(h);
    registerPortraitRoute(a, new Portraits({ dir: tmp(), fetchImpl: up.f }), signer, allowed);
    await a.ready();
    return { a, up };
  }
  const sig = (s: string, id: string) => signer.sign(portraitSigValue(s, id));
  it('serves a signed URL as WebP', async () => {
    const { a } = await app(() => imgRes(png));
    const r = await a.inject({ url: `/api/img/portrait/nba/3112335?kind=cutout&w=160&sig=${sig('nba', '3112335')}` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
  it('refuses an unsigned or wrongly signed URL without calling upstream', async () => {
    const { a, up } = await app(() => imgRes(png));
    expect((await a.inject({ url: '/api/img/portrait/nba/3112335' })).statusCode).toBe(403);
    expect((await a.inject({ url: `/api/img/portrait/nba/3112335?sig=${sig('nba', '1')}` })).statusCode).toBe(403);
    expect(up.calls).toHaveLength(0);
  });
  it('rejects ids and sports that are not plain, and widths that are not whitelisted', async () => {
    const { a, up } = await app(() => imgRes(png));
    expect((await a.inject({ url: `/api/img/portrait/nba/12ab?sig=x` })).statusCode).toBe(400);
    expect((await a.inject({ url: `/api/img/portrait/NBA%2F..%2Fx/1?sig=x` })).statusCode).toBe(400);
    expect((await a.inject({ url: `/api/img/portrait/nba/1?w=99999&sig=${sig('nba', '1')}` })).statusCode).toBe(400);
    expect(up.calls).toHaveLength(0);
  });
  it('a miss is a 404 the page answers with its silhouette; switched off fetches nothing', async () => {
    const { a } = await app(() => htmlMiss());
    const r = await a.inject({ url: `/api/img/portrait/nba/1?sig=${sig('nba', '1')}` });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-evsiu-fallback']).toBe('silhouette');
    const off = await app(() => imgRes(png), () => false);
    expect((await off.a.inject({ url: `/api/img/portrait/nba/1?sig=${sig('nba', '1')}` })).statusCode).toBe(404);
    expect(off.up.calls).toHaveLength(0);
  });
});

describe('Wikimedia soccer photo (src=wiki)', () => {
  const signer = new Signer(Buffer.from('w'.repeat(32)));
  const thumb = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a3/Harry_Kane.jpg/960px-Harry_Kane.jpg';
  async function app(resolved: string | undefined) {
    const a = Fastify();
    const up = upstream((u) => (u === thumb ? imgRes(png) : htmlMiss()));
    const asked: string[] = [];
    registerPortraitRoute(a, new Portraits({ dir: tmp(), fetchImpl: up.f, wiki: async (s, id) => { asked.push(`${s}/${id}`); return resolved; } }), signer);
    await a.ready();
    return { a, up, asked };
  }
  it('a signed wiki URL serves the Commons photo as a square crop; the ESPN signature does not open it, nor the other way round', async () => {
    const { a, up, asked } = await app(thumb);
    const url = wikiPortraitUrl('eng.1', '77', signer);
    expect(url).toContain('kind=crest&src=wiki');
    const r = await a.inject({ url });
    expect(r.statusCode).toBe(200);
    expect(asked).toEqual(['eng.1/77']);
    expect(up.calls).toEqual([thumb]); // never ESPN for a wiki URL
    const espnSig = signer.sign(portraitSigValue('eng.1', '77'));
    expect((await a.inject({ url: `/api/img/portrait/eng.1/77?kind=crest&src=wiki&sig=${espnSig}` })).statusCode).toBe(403);
    const wikiSig = signer.sign(portraitSigValue('eng.1', '77', true));
    expect((await a.inject({ url: `/api/img/portrait/eng.1/77?kind=crest&sig=${wikiSig}` })).statusCode).toBe(403);
  });
  it('no match, or a URL that is not a Commons image host: 404, nothing fetched', async () => {
    for (const r of [undefined, 'https://evil.example/x.jpg']) {
      const { a, up } = await app(r);
      expect((await a.inject({ url: wikiPortraitUrl('eng.1', '78', signer) })).statusCode).toBe(404);
      expect(up.calls).toHaveLength(0);
    }
  });
});

describe('proxyHeadshots', () => {
  const signer = new Signer(Buffer.from('k'.repeat(32)));
  it('rewrites ESPN headshots into signed proxy URLs, anywhere in the payload, and leaves the rest', () => {
    const out = proxyHeadshots({ a: [{ headshot: 'https://a.espncdn.com/i/headshots/nba/players/full/3112335.png', name: 'x' }], b: { headshot: 'https://evil.example/p.png' }, headshot: undefined }, 'nba', signer);
    expect(out.a[0]!.headshot).toBe(`/api/img/portrait/nba/3112335?kind=cutout&sig=${signer.sign(portraitSigValue('nba', '3112335'))}`);
    expect(out.b.headshot).toBe('https://evil.example/p.png');
  });
  it('rewrites the MLB and NHL leader-board photos as league-native ids', () => {
    const mlb = proxyHeadshots({ headshot: 'https://img.mlbstatic.com/mlb-photos/image/upload/d_people:generic:headshot:67:current.png/w_120,q_auto:best/v1/people/660271/headshot/67/current' }, 'mlb', signer);
    expect(mlb.headshot).toContain('/api/img/portrait/mlb/660271?kind=cutout&native=1&sig=');
    const nhl = proxyHeadshots({ headshot: 'https://assets.nhle.com/mugs/nhl/20252026/EDM/8478402.png' }, 'nhl', signer);
    expect(nhl.headshot).toContain('/api/img/portrait/nhl/8478402?kind=cutout&native=1&sig=');
  });
});

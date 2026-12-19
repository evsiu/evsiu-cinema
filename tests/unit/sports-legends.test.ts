import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { LEAGUES } from '../../shared/sports';
import { CLEAR, LEGENDS, clearDistance, commonsPage, commonsThumb, legendCredit, legendsForRow, placeSubject, shuffleDeck } from '../../shared/sports-legends';
import { Legends, registerLegendRoute } from '../../server/src/sports/legends';
import { WIKI_IMG } from '../../server/src/sports/wikiPhoto';

const FREE = /^(CC BY(-SA)? \d(\.\d)?( [A-Z]{2})?|CC0|Public domain)$/;

/** the photo panel at the sizes it takes: a 1080p / 720p TV (1152 x 1080, 768 x 720), a 1920 x 1200 laptop, a 2560 x 1440 monitor */
const PANELS = [{ w: 1152, h: 1080 }, { w: 768, h: 720 }, { w: 1152, h: 1200 }, { w: 1200, h: 1440 }];
/** the league rows of Sports v2: every ESPN league, plus the Olympics and cricket */
const ROWS = [...LEAGUES.map((l) => l.id), 'olympics', 'cricket'];
/** photos per row at least (the curation aims for 4) */
const MIN_SET = Number(process.env.LEGEND_MIN_SET ?? 3);

describe('Sports v2 photos (shared/sports-legends.ts)', () => {
  it('every photo is a Commons file under a free licence, with a caption, an author and a subject inside the frame', () => {
    const ids = new Set<string>();
    for (const l of LEGENDS) {
      expect(ids.has(l.id), l.id).toBe(false);
      ids.add(l.id);
      expect(l.id, l.id).toMatch(/^[a-z0-9-]{3,64}$/);
      expect(commonsThumb(l), l.id).toMatch(WIKI_IMG);
      expect(commonsThumb(l), l.id).toMatch(/^https:\/\/thumb\.wikimedia\.org\/wikipedia\/commons\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+\/1920px-[^/]+$/);
      expect(commonsPage(l), l.id).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
      expect(l.license, l.id).toMatch(FREE);
      expect(l.caption.trim().length, l.id).toBeGreaterThan(5);
      expect(l.caption.length, l.id).toBeLessThanOrEqual(80);
      expect(l.credit.trim().length, l.id).toBeGreaterThan(1);
      expect(l.w >= 1920 && l.h >= 600, `${l.id} size (the hive fetches the 1920 px thumbnail)`).toBe(true);
      for (const v of l.focus) expect(v >= 0 && v <= 100, `${l.id} focus`).toBe(true);
      expect(['in', 'out']).toContain(l.move);
      for (const r of l.rows) expect(ROWS, `${l.id} row ${r}`).toContain(r);
    }
  });

  it(`every league row has its own set of at least ${MIN_SET} photos`, () => {
    const thin = ROWS.filter((r) => legendsForRow(r).length < MIN_SET).map((r) => `${r}: ${legendsForRow(r).length}`);
    expect(thin).toEqual([]);
    expect(legendsForRow('not-a-league')).toEqual([]);
  });

  it('every subject lands in the clear middle of the v2 vignette, on a TV and on a computer screen', () => {
    const dark: string[] = [];
    for (const l of LEGENDS) for (const p of PANELS) {
      const d = clearDistance(placeSubject(l.focus, l, p).subject);
      if (d >= 0.47) dark.push(`${l.id} @${p.w}x${p.h}: ${d.toFixed(2)}`);
    }
    expect(dark).toEqual([]);
    // the numbers are the vignette's own
    const css = readFileSync(join(__dirname, '../../web/src/styles/sports-v2-page.css'), 'utf8');
    expect(css).toContain(`ellipse ${CLEAR.rx}% ${CLEAR.ry}% at ${CLEAR.x}% ${CLEAR.y}%`);
  });

  it('placeSubject shifts a wide photo so its subject comes toward the middle, as far as the crop allows', () => {
    // a 3:2 photo in a square panel: 1.5x as wide, so it can move by a third of its width
    expect(placeSubject([50, 40], { w: 3000, h: 2000 }, { w: 1000, h: 1000 }).subject.map(Math.round)).toEqual([64, 40]);
    // a subject at 20%: as far right as the photo goes (its left edge at the panel's)
    const left = placeSubject([20, 40], { w: 3000, h: 2000 }, { w: 1000, h: 1000 });
    expect(left.objectPosition[0]).toBe(0);
    expect(Math.round(left.subject[0])).toBe(30);
    // the same shape as the panel: nothing to shift
    expect(placeSubject([30, 70], { w: 1000, h: 1000 }, { w: 500, h: 500 }).subject).toEqual([30, 70]);
  });

  it('a new round shuffles the whole set and never starts with the photo on screen', () => {
    const ids = ['a', 'b', 'c', 'd'];
    for (let seed = 0; seed < 50; seed++) {
      let x = seed + 1;
      const rand = () => ((x = (x * 16807) % 2147483647) / 2147483647);
      const d = shuffleDeck(ids, 'b', rand);
      expect([...d].sort()).toEqual(ids);
      expect(d[0]).not.toBe('b');
    }
    expect(shuffleDeck(['only'], 'only')).toEqual(['only']);
  });

  it('the credit names the author and licence (CC BY needs it)', () => {
    expect(legendCredit({ ...LEGENDS[0]!, credit: 'Erik Drost', license: 'CC BY 2.0' })).toBe('Photo: Erik Drost · CC BY 2.0');
    expect(legendCredit({ ...LEGENDS[0]!, license: 'Public domain' })).toBe('Public domain');
  });
});

describe('Legends: the hive fetches each photo once, checks it and serves WebP', () => {
  const jpeg = () => sharp({ create: { width: 1280, height: 853, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
  const id = LEGENDS[0]!.id;

  it('serves a resized WebP, then answers from disk without asking Commons again', async () => {
    const body = await jpeg();
    let calls = 0;
    let ua = '';
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls++;
      ua = String((init?.headers as Record<string, string>)['user-agent']);
      expect(url).toBe(commonsThumb(LEGENDS[0]!));
      return new Response(body, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }) as unknown as typeof fetch;
    const dir = mkdtempSync(join(tmpdir(), 'legends-'));
    const r = await new Legends({ dir, fetchImpl }).get(id, 960);
    expect('miss' in r).toBe(false);
    if ('miss' in r) return;
    expect(r.contentType).toBe('image/webp');
    expect((await sharp(r.body).metadata()).width).toBe(960);
    expect(ua).toMatch(/evsiu-media/); // Wikimedia asks for a descriptive User-Agent
    // a fresh service on the same folder (a restart): from disk, no fetch
    const again = await new Legends({ dir, fetchImpl }).get(id, 960);
    expect('miss' in again).toBe(false);
    expect(calls).toBe(1);
  });

  it('never fetches an id that is not on the list, and turns a bad answer into a miss that is retried later', async () => {
    let calls = 0;
    let now = 1_000_000;
    const fetchImpl = (async () => { calls++; return new Response('<html>not an image</html>', { status: 200, headers: { 'content-type': 'text/html' } }); }) as unknown as typeof fetch;
    const l = new Legends({ dir: mkdtempSync(join(tmpdir(), 'legends-')), fetchImpl, now: () => now });
    expect(await l.get('https://evil.example/x.jpg')).toEqual({ miss: true, reason: 'missing' });
    expect(calls).toBe(0);
    expect(await l.get(id)).toEqual({ miss: true, reason: 'error' });
    expect(await l.get(id)).toEqual({ miss: true, reason: 'error' });
    expect(calls).toBe(1); // within the minute: not asked again
    now += 61_000;
    await l.get(id);
    expect(calls).toBe(2);
  });
});

describe('GET /api/img/legend/:id', () => {
  const id = LEGENDS[1]!.id;
  const app = async (fetchImpl: typeof fetch) => {
    const a = Fastify();
    registerLegendRoute(a, new Legends({ dir: mkdtempSync(join(tmpdir(), 'legends-')), fetchImpl }));
    await a.ready();
    return a;
  };
  const ok = (async () => new Response(await sharp({ create: { width: 1280, height: 853, channels: 3, background: { r: 30, g: 120, b: 60 } } }).jpeg().toBuffer(), { status: 200, headers: { 'content-type': 'image/jpeg' } })) as unknown as typeof fetch;

  it('200 WebP, cached forever, sandboxed; 304 for the same ETag', async () => {
    const a = await app(ok);
    const r = await a.inject({ url: `/api/img/legend/${id}?w=640` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain('sandbox');
    expect((await sharp(r.rawPayload).metadata()).width).toBe(640);
    const again = await a.inject({ url: `/api/img/legend/${id}?w=640`, headers: { 'if-none-match': String(r.headers.etag) } });
    expect(again.statusCode).toBe(304);
  });

  it('404 for an id not on the list (nothing fetched), 400 for a bad width, 404 no-store when Commons fails', async () => {
    let calls = 0;
    const a = await app((async () => { calls++; return new Response('nope', { status: 503 }); }) as unknown as typeof fetch);
    expect((await a.inject({ url: '/api/img/legend/not-a-photo' })).statusCode).toBe(404);
    expect((await a.inject({ url: '/api/img/legend/..%2F..%2Fetc%2Fpasswd' })).statusCode).toBe(404);
    expect(calls).toBe(0);
    expect((await a.inject({ url: `/api/img/legend/${id}?w=abc` })).statusCode).toBe(400);
    expect((await a.inject({ url: `/api/img/legend/${id}?w=99999` })).statusCode).toBe(400);
    const miss = await a.inject({ url: `/api/img/legend/${id}` });
    expect(miss.statusCode).toBe(404);
    expect(miss.headers['cache-control']).toBe('no-store');
  });
});

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { LEAGUES } from '../../shared/sports';
import { LEGENDS, legendById, legendCredit, legendForRow } from '../../shared/sports-legends';
import { Legends } from '../../server/src/sports/legends';
import { WIKI_IMG } from '../../server/src/sports/wikiPhoto';

const FREE = /^(CC BY(-SA)? \d(\.\d)?( [A-Z]{2})?|CC0|Public domain)$/;

describe('Sports v2 photos (shared/sports-legends.ts)', () => {
  it('every photo is a Commons file under a free licence, with a caption, an author and its subject inside the frame', () => {
    const ids = new Set<string>();
    for (const l of LEGENDS) {
      expect(ids.has(l.id), l.id).toBe(false);
      ids.add(l.id);
      expect(l.src, l.id).toMatch(WIKI_IMG);
      expect(l.src, l.id).toMatch(/\/1280px-/);
      expect(l.page, l.id).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
      expect(l.license, l.id).toMatch(FREE);
      expect(l.caption.trim().length, l.id).toBeGreaterThan(5);
      expect(l.credit.trim().length, l.id).toBeGreaterThan(1);
      for (const v of l.focus) expect(v >= 0 && v <= 100, `${l.id} focus`).toBe(true);
      expect(['in', 'out']).toContain(l.move);
    }
  });

  it('every league row has a photo: each ESPN league by its sport, plus the Olympics and cricket rows', () => {
    for (const lg of LEAGUES) expect(legendForRow(lg.id), lg.id).toBeDefined();
    expect(legendForRow('olympics')?.id).toBe('olympics-bolt-2016');
    expect(legendForRow('cricket')?.id).toBe('cricket-kohli-2015');
    expect(legendForRow('nba')?.sports).toContain('basketball');
    expect(legendForRow('not-a-league')).toBeUndefined();
  });

  it('the credit names the author and licence (CC BY needs it)', () => {
    expect(legendCredit(legendById('basketball-lebron-2018')!)).toBe('Photo: Erik Drost · CC BY 2.0');
    expect(legendCredit({ ...LEGENDS[0]!, license: 'Public domain' })).toBe('Public domain');
  });
});

describe('Legends: the hive fetches each photo once, checks it and serves WebP', () => {
  const jpeg = () => sharp({ create: { width: 1280, height: 853, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
  const id = 'basketball-lebron-2018';

  it('serves a resized WebP, then answers from disk without asking Commons again', async () => {
    const body = await jpeg();
    let calls = 0;
    let ua = '';
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls++;
      ua = String((init?.headers as Record<string, string>)['user-agent']);
      expect(url).toBe(legendById(id)!.src);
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

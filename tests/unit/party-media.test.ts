// Watch-party chat media: GIF tokens only ever point at KLIPY, the server's KLIPY search + file proxy, stickers.
import { describe, expect, it } from 'vitest';
import { chatMedia, gifSrc, gifToken, gifUrlOk, STICKERS, stickerToken } from '../../shared/partyMedia';
import { PARTY } from '../../shared/party';
import { parseKlipy, PartyGifs } from '../../server/src/party/gifs';
import { redactUrl } from '../../server/src/security/hardening';
import { PartyRoom } from '../../relay/worker';

const F = 'https://static.klipy.com/ii/abc/12/ab/xyz.webp';

describe('party chat media tokens', () => {
  it('a GIF token round-trips and fits in one chat line', () => {
    const t = gifToken({ url: F, w: 320.4, h: 180 });
    expect(t).toBe(`gif:320x180:${F}`);
    expect(t.length).toBeLessThanOrEqual(PARTY.chatMax);
    expect(chatMedia(t)).toEqual({ kind: 'gif', gif: { url: F, w: 320, h: 180 } });
  });
  it('a token pointing anywhere but KLIPY over https is plain text', () => {
    for (const u of ['http://static.klipy.com/a.webp', 'https://evil.example/a.webp', 'https://klipy.com.evil.example/a.webp', 'https://user:pw@static.klipy.com/a.webp', 'https://static.klipy.com:8443/a.webp', 'javascript:alert(1)']) {
      expect(gifUrlOk(u), u).toBe(false);
      expect(chatMedia(`gif:10x10:${u}`), u).toBeNull();
    }
    expect(chatMedia('gif:10x10:https://static.klipy.com/a.webp extra')).toBeNull();
    expect(gifUrlOk('https://klipy.com/a.webp')).toBe(true);
  });
  it('stickers: known ids only', () => {
    expect(chatMedia(stickerToken('popcorn'))).toEqual({ kind: 'sticker', sticker: STICKERS.find((s) => s.id === 'popcorn') });
    expect(chatMedia('stk:nope')).toBeNull();
    expect(chatMedia('hello')).toBeNull();
    expect(new Set(STICKERS.map((s) => s.id)).size).toBe(STICKERS.length);
  });
  it('each home shows a GIF through its own server', () => {
    expect(gifSrc(F)).toBe(`/api/party/gif?u=${encodeURIComponent(F)}`);
  });
});

const item = (id: number, url = F) => ({ id, slug: `s${id}`, title: `t${id}`, file: { md: { webp: { url, width: 300, height: 200 } }, sm: { webp: { url: url.replace('.webp', '-sm.webp'), width: 150, height: 100 } } } });

describe('KLIPY search through the server', () => {
  it('parses results and drops files on other hosts', () => {
    const r = parseKlipy({ result: true, data: { data: [item(1), item(2, 'https://evil.example/x.webp'), { id: 3 }], has_next: true } });
    expect(r.more).toBe(true);
    expect(r.gifs).toEqual([{ id: '1', url: F, w: 300, h: 200, thumb: F.replace('.webp', '-sm.webp'), title: 't1' }]);
    expect(parseKlipy(null)).toEqual({ gifs: [], more: false });
  });
  it('search puts the key in the path, a steady customer id, and trending for an empty query', async () => {
    const seen: string[] = [];
    const g = new PartyGifs({ key: 'KEY123456', customerId: 'srv', fetch: (async (u: URL) => (seen.push(String(u)), new Response(JSON.stringify({ data: { data: [item(1)] } })))) as unknown as typeof fetch });
    expect((await g.search('  space cats ', 1)).gifs).toHaveLength(1);
    await g.search('', 99);
    expect(seen[0]).toMatch(/^https:\/\/api\.klipy\.com\/api\/v1\/KEY123456\/gifs\/search\?q=space\+cats&per_page=24&page=1&customer_id=srv/);
    expect(seen[1]).toMatch(/\/gifs\/trending\?per_page=24&page=20&customer_id=srv/);
  });
  it('a failing KLIPY is a clean 502', async () => {
    const g = new PartyGifs({ key: 'KEY123456', customerId: 'x', fetch: (async () => new Response('no', { status: 500 })) as unknown as typeof fetch });
    await expect(g.search('a', 1)).rejects.toMatchObject({ status: 502 });
  });
  it('file proxy: KLIPY hosts only, images only, size cap, RAM cache', async () => {
    let calls = 0;
    const body = new Uint8Array([82, 73, 70, 70]);
    const g = new PartyGifs({
      key: 'KEY123456',
      customerId: 'x',
      cacheBytes: 6,
      fetch: (async (u: string) => {
        calls++;
        if (u.endsWith('html.webp')) return new Response('<b>', { headers: { 'content-type': 'text/html' } });
        if (u.endsWith('big.webp')) return new Response(body, { headers: { 'content-type': 'image/webp', 'content-length': String(50 * 1024 * 1024) } });
        return new Response(body, { headers: { 'content-type': 'image/webp' } });
      }) as unknown as typeof fetch,
    });
    await expect(g.file('https://evil.example/a.webp')).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
    expect((await g.file(F)).type).toBe('image/webp');
    await g.file(F);
    expect(calls).toBe(1);
    await expect(g.file('https://static.klipy.com/html.webp')).rejects.toMatchObject({ status: 502 });
    await expect(g.file('https://static.klipy.com/big.webp')).rejects.toMatchObject({ status: 413 });
    await g.file('https://static.klipy.com/b.webp'); // pushes the first out of the 6-byte cache
    await g.file(F);
    expect(calls).toBe(5);
  });
});

describe('nothing of a party is kept after it', () => {
  it('GIFs leave the server RAM after the TTL', async () => {
    let t = 0;
    const g = new PartyGifs({ key: 'KEY123456', customerId: 'x', ttlMs: 1000, now: () => t, fetch: (async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/webp' } })) as unknown as typeof fetch });
    await g.file(F);
    expect(g.cached).toBe(1);
    t = 5000;
    await g.file('https://static.klipy.com/other.webp');
    expect(g.cached).toBe(1);
    g.clear();
    expect(g.cached).toBe(0);
  });
  it('GIF searches and picks are never written to the request log', () => {
    expect(redactUrl('/api/party/gifs?q=my%20secret%20search&page=1')).toBe('/api/party/gifs?[redacted]');
    expect(redactUrl(`/api/party/gif?u=${encodeURIComponent(F)}`)).toBe('/api/party/gif?[redacted]');
  });
  it('the relay room forgets its counter when the last member leaves', async () => {
    const store = new Map<string, unknown>();
    const sockets: object[] = [];
    const state = {
      acceptWebSocket: (ws: object) => sockets.push(ws),
      getWebSockets: () => sockets as never[],
      storage: { get: async (k: string) => store.get(k), put: async (k: string, v: unknown) => void store.set(k, v), deleteAll: async () => store.clear() },
      blockConcurrencyWhile: async <T,>(fn: () => Promise<T>) => fn(),
    };
    const room = new PartyRoom(state as never);
    await Promise.resolve();
    expect(store.get('seq')).toBe(50);
    const ws = (id: string) => ({ send: () => undefined, close: () => undefined, serializeAttachment: () => undefined, deserializeAttachment: () => ({ id, joinedAt: 0, tokens: 0, refilledAt: 0, strikes: 0 }) });
    const a = ws('a');
    const b = ws('b');
    sockets.push(a, b);
    await room.webSocketClose(a as never);
    expect(store.size).toBe(1); // b is still there
    sockets.splice(0, 1);
    await room.webSocketClose(b as never);
    expect(store.size).toBe(0);
  });
});

// Short watch-party links: shared/partyLink.ts (code, id, key, our own SHA-256), relay/links.ts (write once, expiry,
// input checks), web/src/party/crypto.ts sealing (WebCrypto and the plain-http fallback read each other), and the Node
// relay serving it all, including the landing page a friend's link opens.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeInvite, encodeInvite, type PartyInvite } from '../../shared/party';
import { LINK_CODE, LINK_ID, linkCodeOf, linkKeys, newLinkCode, relayHttp, sha256 } from '../../shared/partyLink';
import { handleLink, type LinkEntry } from '../../relay/links';
import { LANDING_CSP, landingHtml } from '../../relay/landing';
import { startRelay } from '../../relay/node';
import { newRoomId, newRoomKey, openLinkText, sealLinkText } from '../../web/src/party/crypto';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

describe('sha256', () => {
  it('matches node for lengths around every block boundary', () => {
    for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) {
      const m = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
      expect(hex(sha256(m))).toBe(createHash('sha256').update(m).digest('hex'));
    }
  });
});

describe('link codes', () => {
  it('are 12 url-safe characters and derive a stable id and key', () => {
    const c = newLinkCode();
    expect(c).toMatch(LINK_CODE);
    const a = linkKeys(c);
    expect(a.id).toMatch(LINK_ID);
    expect(a.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(linkKeys(c)).toEqual(a);
    expect(linkKeys(newLinkCode()).id).not.toBe(a.id);
    expect(a.key.startsWith(a.id)).toBe(false);
  });
  it('are found in what people paste', () => {
    expect(linkCodeOf('Ab3dE9xYz12Q')).toBe('Ab3dE9xYz12Q');
    expect(linkCodeOf(' https://party.evsiu.com/Ab3dE9xYz12Q ')).toBe('Ab3dE9xYz12Q');
    expect(linkCodeOf('https://party.evsiu.com/#Ab3dE9xYz12Q')).toBe('Ab3dE9xYz12Q');
    expect(linkCodeOf('https://media.example.com/together/join#evsiu-party-1.abc')).toBeNull();
    expect(linkCodeOf('https://x.com/Ab3dE9xYz12Qz')).toBeNull();
    expect(linkCodeOf('')).toBeNull();
  });
  it('point at the relay over https', () => {
    expect(relayHttp('wss://r.example.workers.dev')).toBe('https://r.example.workers.dev');
    expect(relayHttp('ws://127.0.0.1:8790')).toBe('http://127.0.0.1:8790');
  });
});

const invite = (x = Date.now() + 3600_000): PartyInvite => ({ v: 1, r: 'wss://relay.example', i: newRoomId(), k: newRoomKey(), t: { kind: 'movie', id: 'tt1', name: 'Dune' }, h: 'Edison', x });

describe('sealing', () => {
  it('opens only with the right key and id, whichever AES the screen has', async () => {
    const long = encodeInvite(invite());
    const { id, key } = linkKeys(newLinkCode());
    const blob = await sealLinkText(key, id, long);
    expect(await openLinkText(key, id, blob)).toBe(long);
    const other = linkKeys(newLinkCode());
    expect(await openLinkText(other.key, id, blob)).toBeNull();
    expect(await openLinkText(key, other.id, blob)).toBeNull();
    // the plain-http fallback (@noble/ciphers) reads WebCrypto's blob
    const subtle = globalThis.crypto.subtle;
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      expect(await openLinkText(key, id, blob)).toBe(long);
      const b2 = await sealLinkText(key, id, long);
      Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
      expect(await openLinkText(key, id, b2)).toBe(long);
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
    }
  });
});

describe('relay link store', () => {
  const mem = () => {
    let e: LinkEntry | undefined;
    return { get: async () => e, put: async (v: LinkEntry) => void (e = v) };
  };
  const blob = 'A'.repeat(60);
  it('keeps a link once, until it expires', async () => {
    const s = mem();
    const now = 1_000_000;
    expect((await handleLink('GET', '', s, now)).status).toBe(404);
    expect((await handleLink('PUT', JSON.stringify({ x: now + 1000, c: blob }), s, now)).status).toBe(201);
    expect((await handleLink('PUT', JSON.stringify({ x: now + 1000, c: 'B'.repeat(60) }), s, now)).status).toBe(409);
    const g = await handleLink('GET', '', s, now + 500);
    expect(g.status).toBe(200);
    expect(JSON.parse(g.body).c).toBe(blob);
    expect((await handleLink('GET', '', s, now + 1001)).status).toBe(404);
  });
  it('refuses bad input', async () => {
    const now = 1_000_000;
    for (const b of ['nope', JSON.stringify({ x: now - 1, c: blob }), JSON.stringify({ x: now + 14 * 3600_000, c: blob }), JSON.stringify({ x: now + 1000, c: 'short' }), JSON.stringify({ x: now + 1000, c: '<script>' + 'a'.repeat(50) }), 'x'.repeat(5000)])
      expect((await handleLink('PUT', b, mem(), now)).status).toBeGreaterThanOrEqual(400);
    expect((await handleLink('DELETE', '', mem(), now)).status).toBe(405);
  });
});

describe('node relay', () => {
  it('stores, hands back and serves the landing page', async () => {
    const r = await startRelay();
    try {
      const http = relayHttp(r.url);
      const long = encodeInvite(invite());
      const code = newLinkCode();
      const { id, key } = linkKeys(code);
      const c = await sealLinkText(key, id, long);
      const put = await fetch(`${http}/link/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: Date.now() + 60_000, c }) });
      expect(put.status).toBe(201);
      expect(put.headers.get('access-control-allow-origin')).toBe('*');
      const got = (await (await fetch(`${http}/link/${id}`)).json()) as LinkEntry;
      expect(decodeInvite((await openLinkText(key, id, got.c))!)?.h).toBe('Edison');
      const page = await fetch(`${http}/${code}`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-security-policy')).toBe(LANDING_CSP);
      expect(await page.text()).toBe(landingHtml);
      expect(await (await fetch(`${http}/`)).text()).toBe('evsiu party relay');
      expect((await fetch(`${http}/link/bad`)).status).toBe(200); // not a link path: the plain health answer
    } finally {
      await r.close();
    }
  });
});

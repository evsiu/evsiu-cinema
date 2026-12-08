// Round 8 (8C) · Web Push (server/src/webpush.ts): RFC 8291 aes128gcm round trip with the receiver's keys (as a
// browser would decrypt it), RFC 8292 VAPID JWT verified with the public key, endpoint allow-list; plus the small
// parsers for Maintainerr / Sportarr / WebVTT.
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { leavingFrom } from '../../server/src/upstream/maintainerr';
import { mergeSports, sportsFromSportarr } from '../../server/src/sports/sportarr';
import { allowedPushEndpoint, encryptPayload, generateVapid, loadVapid, vapidAuthorization } from '../../server/src/webpush';

const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();

/** what the browser does (RFC 8291 §3.4 receiver side) */
function decrypt(body: Buffer, uaPriv: Buffer, uaPub: Buffer, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPub = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPriv);
  const shared = ecdh.computeSecret(asPub);
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1);
}

describe('web push', () => {
  it('aes128gcm payload decrypts with the subscription keys', () => {
    const ua = createECDH('prime256v1');
    const uaPub = ua.generateKeys();
    const auth = randomBytes(16);
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: uaPub.toString('base64url'), auth: auth.toString('base64url') } };
    const msg = Buffer.from(JSON.stringify({ title: 'Ready to watch', body: 'Ashfall is ready to watch' }));
    const body = encryptPayload(sub, msg);
    expect(decrypt(body, ua.getPrivateKey(), uaPub, auth).toString()).toBe(msg.toString());
  });

  it('VAPID: ES256 JWT for the push service origin, verifiable with k=', () => {
    const keys = generateVapid();
    const h = vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'mailto:a@b.c', Date.parse('2026-10-17T00:00:00Z'));
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m).toBeTruthy();
    expect(m[4]).toBe(keys.publicKey);
    const payload = JSON.parse(Buffer.from(m[2], 'base64url').toString());
    expect(payload).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'mailto:a@b.c' });
    const pub = Buffer.from(keys.publicKey, 'base64url');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url'))).toBe(true);
  });

  it('keys are generated once and kept in the cache dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c8-vapid-'));
    expect(loadVapid(dir, {}).publicKey).toBe(loadVapid(dir, {}).publicKey);
  });

  it('only browser push services are accepted as endpoints (no SSRF into the LAN)', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Q', 'https://wns2-par02p.notify.windows.com/w/?token=x']) expect(allowedPushEndpoint(ok)).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://192.168.1.20/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'not a url']) expect(allowedPushEndpoint(bad)).toBe(false);
  });
});

describe('Maintainerr leaving dates', () => {
  it('addDate + deleteAfterDays, active collections only, within the window, earliest per item', () => {
    const now = Date.parse('2026-10-17T12:00:00Z');
    const cols = [
      { id: 1, title: 'Movies — on demand', isActive: true, deleteAfterDays: 30, type: 'movie' },
      { id: 2, title: 'Shows — stale', isActive: true, deleteAfterDays: 10, type: 'show' },
      { id: 3, title: 'Paused', isActive: false, deleteAfterDays: 1, type: 'movie' },
    ];
    const media = new Map([
      [1, [{ collectionId: 1, mediaServerId: 'aa', tmdbId: 1, addDate: '2026-09-25T12:00:00.000Z' }, { collectionId: 1, mediaServerId: 'bb', tmdbId: 2, addDate: '2026-10-16T00:00:00' }]],
      [2, [{ collectionId: 2, mediaServerId: 'aa', addDate: '2026-10-09T12:00:00Z' }, { collectionId: 2, mediaServerId: 'cc', addDate: '2026-10-01T00:00:00Z' }]],
      [3, [{ collectionId: 3, mediaServerId: 'dd', addDate: '2026-10-17T00:00:00Z' }]],
    ]);
    const out = leavingFrom(cols, media, now, 14);
    // aa: Oct 19 via collection 2 (earlier than Oct 25 via 1); cc: overdue → today; bb: Nov 15 (outside); dd: inactive
    expect(out.map((x) => [x.mediaServerId, x.leavingOn.slice(0, 10)])).toEqual([['cc', '2026-10-17'], ['aa', '2026-10-19']]);
  });
});

describe('Sportarr fixtures', () => {
  it('upcoming / live / replay from eventDate (UTC without a zone) and hasFile; finished without a file dropped', () => {
    const now = Date.parse('2026-10-17T20:00:00Z');
    const ev = sportsFromSportarr(
      [
        { id: 1, title: 'Arsenal vs Chelsea', leagueName: 'English Premier League', eventDate: '2026-10-18T14:00:00', hasFile: false, broadcast: 'NBC' },
        { id: 2, title: 'UFC 330', leagueName: 'UFC', eventDate: '2026-10-17T19:00:00Z', hasFile: false },
        { id: 3, title: 'Lakers vs Celtics', leagueName: 'NBA', eventDate: '2026-10-16T01:00:00Z', hasFile: true, homeTeamName: 'Lakers', awayTeamName: 'Celtics', homeScore: '101', awayScore: '99' },
        { id: 4, title: 'Old match', eventDate: '2026-10-10T01:00:00Z', hasFile: false },
      ],
      now,
    );
    expect(ev.map((e) => [e.id, e.status])).toEqual([['sportarr-1', 'upcoming'], ['sportarr-2', 'live'], ['sportarr-3', 'replay']]);
    expect(ev[0].startsAt).toBe('2026-10-18T14:00:00.000Z');
    expect(ev[0].availability.note).toBe('On NBC');
    expect(ev[2].score).toBe('Lakers 101 – 99 Celtics');
    const merged = mergeSports([{ ...ev[2], id: 'jf-x' }], ev);
    expect(merged.map((e) => e.id)).toEqual(['jf-x', 'sportarr-2', 'sportarr-1']);
  });
});

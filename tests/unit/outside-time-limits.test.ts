// A service outside that takes a call and never answers: the call ends by itself (Node's own limit is five minutes).
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KeepTagSync } from '../../server/src/catalog/keeptag';
import { loadVapid, sendPush } from '../../server/src/webpush';

const seen: (AbortSignal | null | undefined)[] = [];
const spy = (async (_u: unknown, init?: RequestInit) => (seen.push(init?.signal), new Response('[]'))) as typeof fetch;

describe('calls to services outside have a time limit', () => {
  it('a push to a phone, and the keep label in Radarr', async () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    await sendPush({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: ua.getPublicKey('base64url'), auth: randomBytes(16).toString('base64url') } }, {}, loadVapid(mkdtempSync(join(tmpdir(), 'vapid-')), {}), 'mailto:a@b.invalid', spy);
    await new KeepTagSync({ label: 'keep', radarr: { url: 'http://radarr', apiKey: 'k' } } as never, spy).sync([]);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

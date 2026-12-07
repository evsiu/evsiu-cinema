// Break-detector audit trail API (server/src/ads/breakroutes.ts): admin only (Kids 403, no session 401), list / summary / picture / label / feed switch.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { FRAME_BYTES } from '../../server/src/ads/breakdetect';
import type { BreakLog } from '../../server/src/ads/breaklog';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let log: BreakLog;
let admin = '';
let kids = '';
const H = (s: string) => ({ 'x-evsiu-session': s });
const login = async (profileId: string, pin?: string) => ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId, pin } })).json() as { session: string }).session;
const A = '/api/admin/breaks';
const pic = new Uint8Array(FRAME_BYTES);
const decl = (feed: string) => log.declared({ feed, key: 'k', start: 10, declaredT: 19, pictures: 18, scores: { live: 0.01 }, start_shot: pic });

beforeAll(async () => {
  fakes = await startFakes();
  const base = process.env.TMPDIR || tmpdir();
  mkdirSync(base, { recursive: true });
  const cacheDir = mkdtempSync(join(base, 'evsiu-bdlog-'));
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent', HEADSTORE: 'off' });
  ({ app } = await buildApp(cfg));
  await app.ready();
  log = (app as unknown as { breakLog: BreakLog }).breakLog;
  admin = await login(J.IDS.edison, '1234');
  kids = await login(J.IDS.kids);
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('break log API: admin only', () => {
  const routes: [string, string, unknown?][] = [
    ['GET', A],
    ['GET', `${A}/summary`],
    ['GET', `${A}/usn-x-0/shot/start`],
    ['POST', `${A}/usn-x-0/label`, { label: 'fp' }],
    ['POST', `${A}/feed/usn`, { enabled: false }],
  ];
  it('Kids get 403 on every route, no session gets 401', async () => {
    for (const [method, url, payload] of routes) {
      expect((await app.inject({ method: method as 'GET', url, headers: H(kids), payload: payload as object })).statusCode, `${method} ${url} as kids`).toBe(403);
      expect((await app.inject({ method: method as 'GET', url, payload: payload as object })).statusCode, `${method} ${url} anonymous`).toBe(401);
    }
  });
  it('and a guest cannot change anything', () => {
    expect(log.feedEnabled('usn')).toBe(true);
    expect(log.list()).toEqual([]);
  });
});

describe('break log API: admin', () => {
  it('lists spans, serves a picture, labels, and the second false positive switches the feed off; re-enable', async () => {
    const [a, b, c] = [decl('usn'), decl('usn'), decl('fast')];
    await log.flush();
    const list = (await app.inject({ method: 'GET', url: `${A}?limit=10`, headers: H(admin) })).json() as { spans: { id: string }[] };
    expect(list.spans.map((s) => s.id)).toEqual([c, b, a]);
    const shot = await app.inject({ method: 'GET', url: `${A}/${a}/shot/start`, headers: H(admin) });
    expect(shot.statusCode === 200 || shot.statusCode === 404).toBe(true); // 404 when this box has no ffmpeg to make the JPEG
    expect((await app.inject({ method: 'GET', url: `${A}/${a}/shot/../../x`, headers: H(admin) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${A}/${a}/shot/nope`, headers: H(admin) })).statusCode).toBe(404);

    const label = async (id: string, l: unknown) => app.inject({ method: 'POST', url: `${A}/${id}/label`, headers: H(admin), payload: { label: l } });
    expect((await label(a, 'bogus')).statusCode).toBe(400);
    expect((await label('usn-zz-0', 'fp')).statusCode).toBe(404);
    const r1 = (await label(a, 'fp')).json() as { disabledNow: boolean };
    expect(r1.disabledNow).toBe(false);
    const r2 = (await label(b, 'fp')).json() as { disabledNow: boolean; summary: { feeds: { feed: string; disabled: unknown }[] } };
    expect(r2.disabledNow).toBe(true);
    expect(r2.summary.feeds.find((f) => f.feed === 'usn')!.disabled).toMatchObject({ by: 'auto' });

    const sum = (await app.inject({ method: 'GET', url: `${A}/summary`, headers: H(admin) })).json() as { total: { declared: number; falsePositive: number; fpRate: number }; feeds: { feed: string; disabled: unknown; fpRate: number | null }[]; autoDisable: { n: number } };
    expect(sum.total).toMatchObject({ declared: 3, falsePositive: 2, fpRate: 1 });
    expect(sum.feeds.map((f) => f.feed)).toEqual(['fast', 'usn']);
    expect(sum.feeds.find((f) => f.feed === 'fast')).toMatchObject({ disabled: null, fpRate: null });
    expect(sum.autoDisable.n).toBe(2);
    expect(log.feedEnabled('usn')).toBe(false);

    expect((await app.inject({ method: 'POST', url: `${A}/feed/usn`, headers: H(admin), payload: { enabled: 'yes' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${A}/feed/nope`, headers: H(admin), payload: { enabled: true } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${A}/feed/usn`, headers: H(admin), payload: { enabled: true } })).statusCode).toBe(200);
    expect(log.feedEnabled('usn')).toBe(true);
    const un = (await app.inject({ method: 'GET', url: `${A}?label=unlabelled`, headers: H(admin) })).json() as { spans: { id: string }[] };
    expect(un.spans.map((s) => s.id)).toEqual([c]);
  });
});

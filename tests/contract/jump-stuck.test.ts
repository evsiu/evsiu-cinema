// A jump whose first picture piece gets no answer from Jellyfin (13 Dec, The Odyssey: Jellyfin held the piece 41 s behind
// another request of the same play, waiting on a throttled ffmpeg) is answered 410 after JUMP_STUCK_MS, so every player starts
// a fresh play at that spot. Neighbouring pieces and the first piece of a play are never cut short.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_HEADER } from '../../shared/api';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const hold = new Set<number>();
let release: (() => void)[] = [];

beforeAll(async () => {
  process.env.JUMP_STUCK_MS = '400';
  fakes = await startFakes({ pieceGate: (n) => (hold.has(n) ? new Promise<void>((r) => release.push(r)) : undefined) });
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-jump-'));
  const webDir = mkdtempSync(join(tmpdir(), 'evsiu-jump-web-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>evsiu</title>');
  const built = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: webDir }));
  app = built.app;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  delete process.env.JUMP_STUCK_MS;
  for (const r of release) r();
  await app?.close();
  await fakes?.close();
});

const piece = async (base: string, n: number) => {
  const t0 = Date.now();
  const r = await app.inject({ method: 'GET', url: `${base}/Videos/${IDS.meridian}/hls1/main/${n}.mp4?runtimeTicks=${n * 30_000_000}` });
  return { status: r.statusCode, code: r.statusCode === 410 ? r.json().code : undefined, ms: Date.now() - t0 };
};

describe('a stuck jump', () => {
  it('is answered 410 jump_stuck once Jellyfin has been silent JUMP_STUCK_MS; a nearby piece and a first piece wait for Jellyfin', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { [SESSION_HEADER]: sid }, payload: { caps: { h264: true, aac: true } } })).json() as PlaybackSession;
    const base = play.url.split('/Videos/')[0];
    // the play's first piece, held 700 ms: not a jump (nothing asked for before it), so it waits for Jellyfin's own answer
    hold.add(40);
    const first = piece(base, 40);
    await new Promise((r) => setTimeout(r, 700));
    release.splice(0).forEach((r) => r());
    expect((await first).status).toBe(404);
    // the next piece, held: a neighbour, not a jump
    hold.add(41);
    const next = piece(base, 41);
    await new Promise((r) => setTimeout(r, 700));
    release.splice(0).forEach((r) => r());
    expect((await next).status).toBe(404);
    // a jump far ahead that Jellyfin never answers
    hold.add(300);
    const jump = await piece(base, 300);
    expect(jump).toMatchObject({ status: 410, code: 'jump_stuck' });
    expect(jump.ms).toBeGreaterThanOrEqual(350);
    expect(jump.ms).toBeLessThan(3000);
    // and a jump back
    hold.add(10);
    expect(await piece(base, 10)).toMatchObject({ status: 410, code: 'jump_stuck' });
    release.splice(0).forEach((r) => r());
  });
});

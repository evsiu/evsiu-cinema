// A picture piece the player drops (a jump aborts the piece it was loading) is dropped at Jellyfin too, at once. Before
// 14 Dec the BFF kept asking until its 45 s timeout and Jellyfin went on serving the piece into a socket nobody read
// (Spider-Man jump to 6300: the old piece "finished serving" 42 s after the player dropped it, the jump waited 40 s).
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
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
let port = 0;
const hold = new Set<number>();
const release: (() => void)[] = [];
const closed = new Map<number, { at: number; answered: boolean }>();

beforeAll(async () => {
  fakes = await startFakes({
    pieceGate: (n) => (hold.has(n) ? new Promise<void>((r) => release.push(r)) : undefined),
    pieceClosed: (n, answered) => closed.set(n, { at: Date.now(), answered }),
  });
  const dir = mkdtempSync(join(tmpdir(), 'evsiu-abort-'));
  const webDir = mkdtempSync(join(tmpdir(), 'evsiu-abort-web-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>evsiu</title>');
  const built = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: dir, STATE_DIR: dir, WEB_DIR: webDir }));
  app = built.app;
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  for (const r of release) r();
  await app?.close();
  await fakes?.close();
});

/** ask for a piece over a real socket and hang up after `ms` */
const askAndDrop = (path: string, ms: number) =>
  new Promise<number>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path }, (res) => res.resume());
    req.on('error', () => {});
    setTimeout(() => {
      const t = Date.now();
      req.destroy();
      resolve(t);
    }, ms);
  });

describe('a dropped piece', () => {
  it('is dropped at Jellyfin within a moment of the player leaving, not after the 45 s timeout', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { [SESSION_HEADER]: sid }, payload: { caps: { h264: true, aac: true } } })).json() as PlaybackSession;
    const base = new URL(play.url, 'http://x').pathname.split('/Videos/')[0];
    hold.add(77);
    const droppedAt = await askAndDrop(`${base}/Videos/${IDS.meridian}/hls1/main/77.mp4?runtimeTicks=${77 * 30_000_000}`, 300);
    for (let i = 0; i < 40 && !closed.has(77); i++) await new Promise((r) => setTimeout(r, 50));
    const c = closed.get(77);
    expect(c).toBeDefined();
    expect(c!.answered).toBe(false);
    expect(c!.at - droppedAt).toBeLessThan(1000);
  });
  it('a piece the player keeps is still answered normally', async () => {
    const play = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { [SESSION_HEADER]: sid }, payload: { caps: { h264: true, aac: true } } })).json() as PlaybackSession;
    const base = play.url.split('/Videos/')[0];
    const r = await app.inject({ method: 'GET', url: `${base}/Videos/${IDS.meridian}/hls1/main/12.mp4?runtimeTicks=${12 * 30_000_000}` });
    expect(r.statusCode).toBe(404);
  });
});

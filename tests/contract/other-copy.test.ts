// "Get another copy" over the real routes, with the real wiring of app.ts: fake Jellyfin and a fake Radarr. What the search picks is in
// tests/unit/copy-swap.test.ts; here: who may ask, which copies are looked at, and that a file with nothing better stays.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
let streams: { Type: string; Language?: string }[] = [];
const arr: string[] = [];
const arrs = [{ name: 'radarr', kind: 'radarr' as const, e: { url: 'http://radarr.test', apiKey: 'k' } }];

beforeAll(async () => {
  fakes = await startFakes({});
  const real = globalThis.fetch;
  const fetchImpl = (async (u: string | URL | Request, i?: RequestInit) => {
    const url = new URL(String(u instanceof Request ? u.url : u));
    if (url.hostname === 'radarr.test') {
      arr.push(`${i?.method ?? 'GET'} ${url.pathname}`);
      if (url.pathname === '/api/v3/movie') return Response.json([{ id: 5, tmdbId: 900001, title: 'Meridian', movieFile: { id: 50, path: '/mnt/media/movies/Meridian/Meridian.mkv' } }]);
      if (url.pathname === '/api/v3/movie/5') return Response.json({ id: 5, tmdbId: 900001, title: 'Meridian', monitored: true, originalLanguage: { name: 'Japanese' } });
      return Response.json(url.pathname.includes('queue') || url.pathname.endsWith('blocklist') ? { records: [] } : []);
    }
    if (url.pathname === '/Items' && url.searchParams.get('Ids') === IDS.meridian) return Response.json({ Items: [{ Id: IDS.meridian, Type: 'Movie', Name: 'Meridian', Path: '/media/movies/Meridian/Meridian.mkv', MediaStreams: streams }] });
    return real(u as never, i);
  }) as typeof fetch;
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-oc-')), WEB_DIR: '/nonexistent' });
  app = (await buildApp(cfg, { fetchImpl, janitorArrs: arrs })).app;
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => { await app?.close(); await fakes?.close(); });

const H = () => ({ 'x-evsiu-session': sid, 'x-evsiu-lang': 'en' });
const url = `/api/other-copy/${IDS.meridian}`;
const settle = async () => {
  await expect.poll(async () => (await app.inject({ url, headers: H() })).json().status, { timeout: 15_000 }).not.toBe('working');
  return (await app.inject({ url, headers: H() })).json();
};

describe('POST /api/other-copy/:id', () => {
  it('needs a signed-in profile', async () => {
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: H() })).json()).toEqual({ status: 'none' });
  });
  it('French copy, English reader, nothing better listed: it was looked for, and the file stays', async () => {
    streams = [{ Type: 'Audio', Language: 'fre' }, { Type: 'Audio', Language: 'jpn' }, { Type: 'Subtitle', Language: 'fre' }];
    expect((await app.inject({ method: 'POST', url, headers: H() })).json()).toEqual({ status: 'working' });
    expect(await settle()).toEqual({ status: 'failed', done: 0, total: 1 });
    expect(arr).toContain('GET /api/v3/movie/5');
    expect(arr.filter((c) => c.startsWith('DELETE'))).toEqual([]);
  });
});

// One BFF against the fake Jellyfin, signed in as Edison, for the resume tests (each file gets its own: /api/play is rate limited per profile).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PlaybackSession } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import * as J from '../fixtures/jellyfin';
import { startFakes } from './fakes';

export const MERIDIAN = 'tmdb-movie-900001';

export async function resumeApp(o: Parameters<typeof startFakes>[0] = {}) {
  process.env.NODE_ENV = 'test';
  const fakes = await startFakes(o);
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-resume-')), WEB_DIR: '/nonexistent', LAN_CIDRS: '127.0.0.0/8' });
  const { app, catalog } = (await buildApp(cfg)) as { app: FastifyInstance; catalog: LiveCatalog };
  await app.ready();
  const sid = ((await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: J.IDS.edison, pin: '1234' } })).json() as { session: string }).session;
  const headers = { 'x-evsiu-session': sid };
  return {
    fakes, app, catalog, headers,
    play: async (id = MERIDIAN, payload: Record<string, unknown> = {}): Promise<PlaybackSession> => {
      const r = await app.inject({ method: 'POST', url: `/api/play/${id}`, headers, payload });
      if (r.statusCode !== 200) throw new Error(r.body);
      return r.json() as PlaybackSession;
    },
    report: (s: Pick<PlaybackSession, 'itemId' | 'mediaSourceId' | 'playSessionId'>, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop', extra: Record<string, unknown> = {}) =>
      app.inject({ method: 'POST', url: '/api/playback/report', headers, payload: { itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec, event, ...extra } }),
    ledger: () => catalog.state.ledger.get(J.IDS.edison, 'movie:tmdb:900001'),
    jfPos: () => (fakes.state.userData.get(J.IDS.edison)?.get(J.IDS.meridian)?.PlaybackPositionTicks ?? 0) / 10_000_000,
    close: async () => { await app.close(); await fakes.close(); },
  };
}

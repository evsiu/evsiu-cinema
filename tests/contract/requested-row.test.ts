// Home's "Requested by You" lists only what is still on its way: a film the library holds left the row, whatever Seerr still says
// (live, 12 Dec 2026: Casablanca, Clayface and Shoplifters were in Ready to play, partly watched, and still "requested").
// Seerr's fixture request: tmdb 900002 (Ashfall), media status 3 (processing).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { describe, expect, it } from 'vitest';
import type { HomeData } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';

async function home(extra: BaseItemDto[], playedAt?: number): Promise<HomeData> {
  const fakes = await startFakes({ extraJellyfinItems: extra });
  const cfg = loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-req-')), WEB_DIR: '/nonexistent' });
  const { app, catalog } = await buildApp(cfg);
  try {
    await app.ready();
    if (playedAt !== undefined) catalog!.state.ledger.record(IDS.edison, { key: 'movie:tmdb:900002', kind: 'movie', tmdb: 900002, title: 'Ashfall', durationSec: 6000, positionSec: 1800, at: playedAt, source: 'report' });
    const sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session as string;
    let h: HomeData | undefined;
    // Home answers partial while slow parts build; ask until whole
    for (let i = 0; i < 20; i++) {
      const r = await app.inject({ method: 'GET', url: '/api/home', headers: { 'x-evsiu-session': sid } });
      h = r.json() as HomeData;
      if (!(h as { partial?: boolean }).partial && r.headers['x-evsiu-partial'] !== '1') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    return h!;
  } finally {
    await app.close();
    await fakes.close();
  }
}
const requested = (h: HomeData) => h.rows.find((r) => r.id === 'preparing')?.items.map((i) => i.title.tmdbId) ?? [];

describe('Requested by You', () => {
  it('a requested film the library does not hold yet is listed', async () => {
    expect(requested(await home([]))).toContain(900002);
  });
  it('once the library holds the film it leaves the row (it is in Ready to play)', async () => {
    const owned: BaseItemDto = { Id: 'aaaaaaaaaaaabbbbccccdddd00900002', Name: 'Ashfall', SortName: 'ashfall', Type: 'Movie', ProductionYear: 2026, ProviderIds: { Tmdb: '900002' }, ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'], DateCreated: '2026-12-01T10:00:00Z', Genres: ['Drama'] } as BaseItemDto;
    expect(requested(await home([owned]))).not.toContain(900002);
  });
  // live, 12 Dec 2026 after PR 247: 9 of 13 were films already started and then cleared from the library; nothing was fetching them
  it('a film you played after asking for it arrived: it leaves the row (it is in Continue Watching)', async () => {
    expect(requested(await home([], Date.parse('2026-11-01T00:00:00Z')))).not.toContain(900002); // request 13 Oct, play 1 Nov
  });
  it('a play from before the request does not hide it (asked again to watch again)', async () => {
    expect(requested(await home([], Date.parse('2026-10-01T00:00:00Z')))).toContain(900002);
  });
});

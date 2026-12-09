// A title marked watched in Jellyfin without a LastPlayedDate (manual "mark played", Trakt, another client) must still reach the ledger,
// so it survives Maintainerr / the janitor / a wipe removing the item.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProgressService } from '../../server/src/catalog/progress';
import { StateDb } from '../../server/src/state';

describe('importFromJellyfin', () => {
  it('keeps watched items that have no LastPlayedDate, and a later real report still wins', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pi-')), 's.db'));
    const movie = { Id: 'm1', Type: 'Movie', Name: 'Heat', ProviderIds: { Tmdb: '949' }, UserData: { Played: true } };
    const dated = { Id: 'm2', Type: 'Movie', Name: 'Alien', ProviderIds: { Tmdb: '348' }, UserData: { Played: true, LastPlayedDate: '2026-10-01T00:00:00Z' } };
    const jf = { progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [movie, dated] : []), providerIds: async () => new Map() };
    const svc = new ProgressService(jf as never, st.ledger, 'key');
    await svc.importFromJellyfin('u1', 'key', true);
    expect(st.ledger.get('u1', 'movie:tmdb:949')?.played).toBe(true);
    expect(st.ledger.get('u1', 'movie:tmdb:348')?.played).toBe(true);
  });

  // 8 Dec 2026: Jellyfin marked Spider-Man played at 14 min of 145 (a stop it got around a server restart); the janitor read that as
  // "finished" and removed the film 2 h later
  it('does not adopt a Played mark Jellyfin set while this app had the title part-way, and puts the position back', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pi-')), 's.db'));
    const t = Date.parse('2026-12-08T14:30:00Z');
    st.ledger.record('u1', { key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 870, durationSec: 8700, at: t, source: 'report', itemId: 'm1' });
    const film = { Id: 'm1', Type: 'Movie', Name: 'Spider-Man', ProviderIds: { Tmdb: '1' }, UserData: { Played: true, LastPlayedDate: '2026-12-08T14:37:29Z' } };
    const writes: { itemId: string; ud: Record<string, unknown> }[] = [];
    const jf = {
      progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [film] : []),
      providerIds: async () => new Map(),
      writeUserData: async (_t: string, _u: string, itemId: string, ud: Record<string, unknown>) => void writes.push({ itemId, ud }),
    };
    const svc = new ProgressService(jf as never, st.ledger, 'key', () => t + 3_600_000);
    await svc.importFromJellyfin('u1', 'key', true);
    const row = st.ledger.get('u1', 'movie:tmdb:1');
    expect(row?.played).toBe(false);
    expect(row?.positionSec).toBe(870);
    expect(svc.suspectPlayed).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(writes[0].itemId).toBe('m1');
  });

  it('still adopts a Played mark long after the last report here (finished in another Jellyfin app)', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pi-')), 's.db'));
    const t = Date.parse('2026-12-08T14:30:00Z');
    st.ledger.record('u1', { key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 870, durationSec: 8700, at: t, source: 'report', itemId: 'm1' });
    const film = { Id: 'm1', Type: 'Movie', Name: 'Spider-Man', ProviderIds: { Tmdb: '1' }, UserData: { Played: true, LastPlayedDate: '2026-12-08T20:00:00Z' } };
    const jf = { progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [film] : []), providerIds: async () => new Map() };
    const svc = new ProgressService(jf as never, st.ledger, 'key', () => t + 8 * 3_600_000);
    await svc.importFromJellyfin('u1', 'key', true);
    expect(st.ledger.get('u1', 'movie:tmdb:1')?.played).toBe(true);
  });
  it('does not adopt a late Played mark when every stop came through this app (a play opened without its reports, 9 Dec Spider-Man)', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pi-')), 's.db'));
    const t = Date.parse('2026-12-08T19:20:00Z');
    st.ledger.record('u1', { key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 870, durationSec: 8700, at: t, source: 'report', itemId: 'm1' });
    const film = { Id: 'm1', Type: 'Movie', Name: 'Spider-Man', ProviderIds: { Tmdb: '1' }, UserData: { Played: true, LastPlayedDate: '2026-12-09T19:16:52Z' } };
    const writes: unknown[] = [];
    const jf = {
      progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [film] : []), providerIds: async () => new Map(),
      playbackStops: async () => new Map([['m1', { app: 3, other: 0 }]]), writeUserData: async (...a: unknown[]) => void writes.push(a),
    };
    const svc = new ProgressService(jf as never, st.ledger, 'key', () => t + 24 * 3_600_000);
    await svc.importFromJellyfin('u1', 'key', true);
    expect(st.ledger.get('u1', 'movie:tmdb:1')?.played).toBe(false);
    expect(st.ledger.get('u1', 'movie:tmdb:1')?.positionSec).toBe(870);
    expect(svc.suspectPlayed).toHaveLength(1);
  });

  it('adopts it when another Jellyfin client stopped the title', async () => {
    const st = new StateDb(join(mkdtempSync(join(tmpdir(), 'pi-')), 's.db'));
    const t = Date.parse('2026-12-08T19:20:00Z');
    st.ledger.record('u1', { key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 870, durationSec: 8700, at: t, source: 'report', itemId: 'm1' });
    const film = { Id: 'm1', Type: 'Movie', Name: 'Spider-Man', ProviderIds: { Tmdb: '1' }, UserData: { Played: true, LastPlayedDate: '2026-12-09T19:16:52Z' } };
    const jf = { progressItems: async (_t: string, _u: string, f: string) => (f === 'played' ? [film] : []), providerIds: async () => new Map(), playbackStops: async () => new Map([['m1', { app: 1, other: 1 }]]) };
    const svc = new ProgressService(jf as never, st.ledger, 'key', () => t + 24 * 3_600_000);
    await svc.importFromJellyfin('u1', 'key', true);
    expect(st.ledger.get('u1', 'movie:tmdb:1')?.played).toBe(true);
  });
});

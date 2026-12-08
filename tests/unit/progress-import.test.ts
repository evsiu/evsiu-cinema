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
});

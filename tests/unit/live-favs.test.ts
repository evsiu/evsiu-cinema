import { describe, expect, it } from 'vitest';
import { StateDb } from '../../server/src/state';

describe('Live channel favourites are kept by us, by stable name — not only on Jellyfin ids', () => {
  it('persist per profile, upsert, delete, and survive reopening the file', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'favs-')), 's.db');
    const a = new StateDb(file);
    a.setLiveFav('u1', 'cnninternational', 'CNN International', true);
    a.setLiveFav('u1', 'espn', 'ESPN', true);
    a.setLiveFav('u2', 'espn', 'ESPN', true);
    a.setLiveFav('u1', 'espn', 'ESPN', true); // idempotent
    a.close();
    const b = new StateDb(file);
    expect([...b.liveFavs('u1').keys()].sort()).toEqual(['cnninternational', 'espn']);
    expect([...b.liveFavs('u2').keys()]).toEqual(['espn']);
    b.setLiveFav('u1', 'espn', 'ESPN', false);
    expect([...b.liveFavs('u1').keys()]).toEqual(['cnninternational']);
    expect([...b.liveFavs('u2').keys()]).toEqual(['espn']);
    b.close();
  });
});

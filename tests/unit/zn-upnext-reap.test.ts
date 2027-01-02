// Removing a title from Up Next also removes what the app fetched ahead for it (the pre-warm ledger is the record), and nothing else.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LiveCatalog as Catalog } from '../../server/src/catalog/catalog';
import { EpisodeOrder } from '../../server/src/pipeline/episode-order';
import { PrewarmLedger } from '../../server/src/playback/prewarm-ledger';

type Any = Record<string, any>;
const EP = 'tmdb-tv-7:tmdbep-7-1-3';
function make(o: { claims?: string[]; started?: boolean; othersKeep?: Any[]; flag?: string; movie?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reap-'));
  const ledger = new PrewarmLedger(dir, 100);
  for (const k of o.claims ?? [EP]) ledger.claim(k);
  const cancelEpisode = vi.fn(async () => ({ found: true, fileDeleted: true, queueRemoved: 1, unmonitored: true, commandsCancelled: 0, downloadIds: [] as string[] }));
  const cancelMovie = vi.fn(async () => ({ found: true, fileDeleted: true, queueRemoved: 0, unmonitored: true, commandsCancelled: 0 }));
  const deleteItem = vi.fn(async () => undefined);
  const audit: Any[] = [];
  const c = Object.create(Catalog.prototype) as Any;
  Object.assign(c, {
    cfg: { cacheDir: dir, prewarmDailyBudget: 100 }, ledger,
    dismissKeyOf: async () => (o.movie ? 'tmdb:movie:9' : 'tmdb:show:7'),
    progress: { ledger: { all: () => [{ profile: 'p1' }, { profile: 'p2' }] }, positionOf: (p: string, keys: string[]) => (o.started && p === 'p2' && keys.some((k) => k.startsWith('ep:') || k.startsWith('movie:')) ? { played: true, positionSec: 10 } : undefined), keepSet: () => [{ profile: 'p1', kind: 'episode', tmdb: 7, season: 1, episode: 3 }, ...(o.othersKeep ?? [])] },
    state: { audit: { add: (a: Any) => audit.push(a) } },
    tvdbFor: async () => 70, placeFor: async () => undefined, order: new EpisodeOrder(), tmdbIndex: async () => new Map([['tv:7', 'jfseries'], ['movie:9', 'jfmovie']]),
    episodes: { enabled: true, cancelEpisode }, researcher: { cancelMovie },
    jf: { episodeBySE: async () => ({ Id: 'jfep1' }), deleteItem, invalidateUser: () => undefined },
    cache: { invalidate: () => undefined }, purgeClient: async (x: Any) => x, sweepCancel: async (_key: string, run: () => Promise<unknown>) => run(),
  });
  return { c, ledger, cancelEpisode, cancelMovie, deleteItem, audit };
}
const S = { userId: 'p1', token: 't', profile: { name: 'Edison' } } as never;

describe('Up Next removal reaps what was fetched ahead', () => {
  it('an unwatched pre-warmed next episode is cancelled, its file and Jellyfin item removed, the claim forgotten and an audit line written', async () => {
    const t = make();
    const r = await (t.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-tv-7');
    expect(r).toMatchObject({ episodes: 1, kept: 0 });
    expect(t.cancelEpisode).toHaveBeenCalledWith(70, 1, 3, expect.objectContaining({ deleteFile: true }));
    expect(t.deleteItem).toHaveBeenCalledWith('jfep1');
    expect(t.ledger.keysFor('tmdb-tv-7')).toEqual([]);
    expect(t.audit[0]).toMatchObject({ action: 'upnext.reap', ok: true });
  });
  it('an episode another profile has started or finished is kept', async () => {
    const t = make({ started: true });
    const r = await (t.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-tv-7');
    expect(r).toMatchObject({ episodes: 0, kept: 1 });
    expect(t.cancelEpisode).not.toHaveBeenCalled();
    expect(t.deleteItem).not.toHaveBeenCalled();
  });
  it("an episode another profile's keep list holds (they are following the show) is kept", async () => {
    const t = make({ othersKeep: [{ profile: 'p2', kind: 'episode', tmdb: 7, season: 1, episode: 3 }] });
    const r = await (t.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-tv-7');
    expect(r).toMatchObject({ episodes: 0, kept: 1 });
    expect(t.cancelEpisode).not.toHaveBeenCalled();
  });
  it('a title the app never pre-warmed (the person added it) is never touched', async () => {
    const t = make({ claims: [] });
    const r = await (t.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-tv-7');
    expect(r).toEqual({ episodes: 0, movie: false, kept: 0 });
    expect(t.cancelEpisode).not.toHaveBeenCalled();
    expect(t.deleteItem).not.toHaveBeenCalled();
  });
  it('a pre-warmed film nobody started is removed; one somebody started is kept', async () => {
    const a = make({ movie: true, claims: ['tmdb-movie-9'] });
    expect((await (a.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-movie-9')).movie).toBe(true);
    expect(a.cancelMovie).toHaveBeenCalledWith(9, true);
    expect(a.deleteItem).toHaveBeenCalledWith('jfmovie');
    const b = make({ movie: true, claims: ['tmdb-movie-9'], started: true });
    expect((await (b.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-movie-9')).kept).toBe(1);
    expect(b.cancelMovie).not.toHaveBeenCalled();
  });
  it('UPNEXT_REMOVE_DELETES_WARM=off turns it off', async () => {
    const was = process.env.UPNEXT_REMOVE_DELETES_WARM;
    process.env.UPNEXT_REMOVE_DELETES_WARM = 'off';
    try {
      const t = make();
      expect(await (t.c.reapWarmed as (s: never, id: string) => Promise<Any>)(S, 'tmdb-tv-7')).toEqual({ episodes: 0, movie: false, kept: 0 });
      expect(t.cancelEpisode).not.toHaveBeenCalled();
    } finally { if (was === undefined) delete process.env.UPNEXT_REMOVE_DELETES_WARM; else process.env.UPNEXT_REMOVE_DELETES_WARM = was; }
  });
});

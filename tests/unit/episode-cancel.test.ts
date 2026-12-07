// "Cancel" on the Preparing screen: one episode's fetch is stopped and nothing is kept (server/src/pipeline/episodeget.ts cancelEpisode)
import { describe, expect, it } from 'vitest';
import { EpisodeGetter } from '../../server/src/pipeline/episodeget';

const E = { url: 'http://sonarr', apiKey: 'k' };

function world(over: { hasFile?: boolean; monitored?: boolean } = {}) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const m = init?.method ?? 'GET';
    calls.push(`${m} ${u.pathname}${u.search}`);
    if (init?.body) bodies[`${m} ${u.pathname}`] = JSON.parse(String(init.body));
    const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname === '/api/v3/series') return j([{ id: 12, tvdbId: 99, seriesType: 'standard' }]);
    if (u.pathname === '/api/v3/episode') return j([
      { id: 890, seriesId: 12, seasonNumber: 1, episodeNumber: 12, monitored: true, hasFile: true, episodeFileId: 63 },
      { id: 891, seriesId: 12, seasonNumber: 1, episodeNumber: 13, monitored: over.monitored ?? true, hasFile: over.hasFile ?? false, episodeFileId: over.hasFile ? 64 : 0 },
    ]);
    if (u.pathname === '/api/v3/command' && m === 'GET') return j([
      { id: 7, name: 'EpisodeSearch', status: 'started', body: { episodeIds: [891] } },
      { id: 8, name: 'EpisodeSearch', status: 'started', body: { episodeIds: [890] } },
      { id: 9, name: 'RssSync', status: 'started', body: {} },
      { id: 10, name: 'EpisodeSearch', status: 'completed', body: { episodeIds: [891] } },
    ]);
    if (u.pathname === '/api/v3/queue' && m === 'GET') return j({ records: [{ id: 31, episodeId: 891 }, { id: 32, episodeId: 890 }] });
    return j({});
  }) as unknown as typeof fetch;
  return { calls, bodies, g: new EpisodeGetter({ now: E }, fetchImpl, async () => undefined) };
}

describe('EpisodeGetter.cancelEpisode', () => {
  it('stops only this episode: un-monitors it, cancels its running search, drops its queue row (not blocklisted)', async () => {
    const w = world();
    const r = await w.g.cancelEpisode(99, 1, 13, { deleteFile: true });
    expect(r).toEqual({ found: true, unmonitored: true, queueRemoved: 1, commandsCancelled: 1, fileDeleted: false, downloadIds: [] });
    expect(w.bodies['PUT /api/v3/episode/monitor']).toEqual({ episodeIds: [891], monitored: false });
    expect(w.calls).toContain('DELETE /api/v3/command/7');
    expect(w.calls).not.toContain('DELETE /api/v3/command/8'); // another episode's search
    expect(w.calls).not.toContain('DELETE /api/v3/command/10'); // already finished
    expect(w.calls).toContain('DELETE /api/v3/queue/31?removeFromClient=true&blocklist=false&skipRedownload=true');
    expect(w.calls.some((c) => c.includes('/queue/32'))).toBe(false);
    expect(w.calls.some((c) => c.includes('/episodefile/'))).toBe(false);
  });
  it('deletes the imported file only when the caller says the library does not hold it', async () => {
    const a = world({ hasFile: true });
    expect((await a.g.cancelEpisode(99, 1, 13, { deleteFile: true })).fileDeleted).toBe(true);
    expect(a.calls).toContain('DELETE /api/v3/episodefile/64');
    const b = world({ hasFile: true });
    expect((await b.g.cancelEpisode(99, 1, 13, { deleteFile: false })).fileDeleted).toBe(false);
    expect(b.calls.some((c) => c.includes('/episodefile/'))).toBe(false);
  });
  it('an episode that is not monitored is not PUT again; an unknown episode or show changes nothing', async () => {
    const w = world({ monitored: false });
    expect((await w.g.cancelEpisode(99, 1, 13, { deleteFile: true })).unmonitored).toBe(false);
    expect(w.calls.some((c) => c.startsWith('PUT'))).toBe(false);
    const x = world();
    expect(await x.g.cancelEpisode(99, 1, 99, { deleteFile: true })).toMatchObject({ found: false });
    expect(x.calls.some((c) => c.startsWith('PUT') || c.startsWith('DELETE'))).toBe(false);
  });
});

// Play on a show, with no episode named, goes on where this profile is in it (23 Dec 2026).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TitleDetail } from '../../shared/types';
import * as J from '../fixtures/jellyfin';
import { resumeApp } from './resume-app';

let A: Awaited<ReturnType<typeof resumeApp>>;
beforeAll(async () => { A = await resumeApp(); });
afterAll(() => A?.close());

describe('a Play on the show itself starts the episode this profile is in (title page, evsiu Home, voice: no episode named)', () => {
  const SHOW = 'tmdb-tv-900101';
  const detail = async () => (await A.app.inject({ method: 'GET', url: `/api/title/show/${SHOW}`, headers: A.headers })).json() as TitleDetail;

  it('a part-way episode, although Jellyfin says another one is next', async () => {
    const two = await A.play(SHOW, { episodeId: `jfep-${J.IDS.ep2}` });
    await A.report(two, 900, 'progress');
    await A.report(two, 900, 'stop');
    const s = await A.play(SHOW);
    expect(s.itemId).toBe(J.IDS.ep2);
    expect(s.startSec).toBe(896);
    const d = await detail();
    expect(d.nextEpisodeId).toBe(`jfep-${J.IDS.ep2}`);
    expect(d.seasons?.[0]?.episodes.find((e) => e.number === 2)?.user).toMatchObject({ positionSec: 900 });
    await A.report(s, 900, 'stop');
  });

  it('that episode finished: the one after it', async () => {
    const two = await A.play(SHOW, { episodeId: `jfep-${J.IDS.ep2}` });
    await A.report(two, 51 * 60, 'progress');
    await A.report(two, 51 * 60, 'stop');
    expect((await A.play(SHOW)).itemId).toBe(J.IDS.ep3);
    expect((await detail()).nextEpisodeId).toBe(`jfep-${J.IDS.ep3}`);
  });

  it('taken off Continue Watching: Play still goes on where it was', async () => {
    const one = await A.play(SHOW, { episodeId: `jfep-${J.IDS.ep1}` });
    await A.report(one, 1000, 'progress');
    await A.report(one, 1000, 'stop');
    A.catalog.state.ledger.hide(J.IDS.edison, 'ep:tmdb:900101');
    expect((await A.play(SHOW)).itemId).toBe(J.IDS.ep1);
  });

  it('a show the ledger never saw: Jellyfin is asked about THIS show, part-way episodes included', async () => {
    A.catalog.state.db.prepare("DELETE FROM progress WHERE key LIKE 'ep:%'").run();
    const n = A.fakes.calls.length;
    expect((await A.play(SHOW)).itemId).toBe(J.IDS.ep3);
    const q = A.fakes.calls.slice(n).find((c) => c.path === '/Shows/NextUp')?.query as Record<string, string>;
    expect(q.seriesId).toBe(J.IDS.lowtide);
    expect(String(q.enableResumable)).toBe('true');
  });
});

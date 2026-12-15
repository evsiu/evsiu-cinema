// 15 Dec 2026, live: "Bad Gateway" on the Live page at 15:29Z (a restart) and again 15:30:21Z / 15:30:41Z (the half-hour move).
// Causes: (1) at each half hour the 36 h guide (Sports dock, keep-warm) never reused the last window (it ends 30 min short), so it
// waited on Jellyfin's ~13 s, 26 MB programme query; (2) that query shared Jellyfin's 20 s time limit and ran past it when Jellyfin
// was busy -> 502; (3) a restart had no earlier guide at all. Now: an earlier guide answers even when short, a failed query falls back
// to it, the query gets 90 s, and the last guide is kept on disk for the next start.
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { GUIDE_QUERY_TIMEOUT_MS, LiveTvService } from '../../server/src/live/livetv';
import { guideDiskCopy, trimProgram, type GuideDiskCopy } from '../../server/src/live/guidedisk';

const s = { token: 't', userId: 'u1', isKids: false };
const channels = [{ Id: 'c1', Name: 'One', ChannelNumber: '1' }];
const mk = (id: string, start: string, end: string) => ({ Id: id, ChannelId: 'c1', Name: id, StartDate: start, EndDate: end, Overview: `about ${id}` });
const items = [mk('old', '2026-10-29T14:00:00Z', '2026-10-29T14:45:00Z'), mk('now', '2026-10-29T15:00:00Z', '2026-10-29T16:00:00Z')];
const tick = () => new Promise((r) => setTimeout(r, 0));

function rig(disk?: GuideDiskCopy, t0 = '2026-10-29T15:20:00Z') {
  let t = Date.parse(t0);
  const gates: Array<{ go: () => void; fail: () => void }> = [];
  const getPrograms = vi.fn((_req: unknown, _opts?: { timeout?: number }) => new Promise((res, rej) => {
    gates.push({ go: () => res({ data: { Items: items } }), fail: () => rej(Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' })) });
  }));
  const getLiveTvChannels = vi.fn(async () => ({ data: { Items: channels } }));
  const svc = new LiveTvService({ liveTv: () => ({ getPrograms, getLiveTvChannels }) } as never, new SwrCache(() => t), () => t, undefined, disk);
  return { svc, gates, getPrograms, setNow: (x: string) => (t = Date.parse(x)) };
}

async function loadFirst(r: ReturnType<typeof rig>, hours = 36) {
  const n = r.gates.length;
  const p = r.svc.guide(s, hours);
  for (let i = 0; i < 200 && r.gates.length === n; i++) await new Promise((res) => setTimeout(res, 5));   // (a disk read comes first)
  r.gates.at(-1)!.go();
  return p;
}

describe('the half-hour move never waits on Jellyfin once a guide exists', () => {
  it('a 36 h guide (Sports dock, keep-warm) is answered from the last window, which ends 30 min short', async () => {
    const r = rig();
    await loadFirst(r);
    r.setNow('2026-10-29T15:30:05Z');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const next = r.svc.guide(s, 36);
      await vi.advanceTimersByTimeAsync(1600);
      const g = await next;   // answered while the new query is still running (its gate is never opened here)
      expect(g[0]!.programs.map((p) => p.id)).toEqual(['now']);
      expect(r.getPrograms).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the new window failing (Jellyfin past its time limit) answers with the last window, not a 502', async () => {
    const r = rig();
    await loadFirst(r);
    r.setNow('2026-10-29T15:30:05Z');
    const next = r.svc.guide(s, 36);
    await tick();
    r.gates[1]!.fail();
    expect((await next)[0]!.programs.map((p) => p.id)).toEqual(['now']);
    // and a later ask, with the last window still the newest, answers from it again while a new try runs
    const again = r.svc.guide(s, 6);
    await tick();
    r.gates[2]!.fail();
    expect((await again)[0]!.programs.map((p) => p.id)).toEqual(['now']);
  });

  it('with no earlier guide at all, a failure is still an error (nothing to show)', async () => {
    const r = rig();
    const p = r.svc.guide(s, 36);
    await tick();
    r.gates[0]!.fail();
    await expect(p).rejects.toThrow(/timeout/);
  });

  it('the programme query gets its own, longer time limit than Jellyfin\'s shared 20 s', async () => {
    const r = rig();
    await loadFirst(r);
    expect(r.getPrograms.mock.calls[0]![1]).toEqual({ timeout: GUIDE_QUERY_TIMEOUT_MS });
    expect(GUIDE_QUERY_TIMEOUT_MS).toBeGreaterThan(20_000);
  });
});

describe('a restart answers the first guide from the copy on disk', () => {
  it('writes the loaded guide once per window and a new process answers from it while its own query runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'guide-'));
    const a = rig(guideDiskCopy(dir, () => Date.parse('2026-10-29T15:20:00Z')));
    await loadFirst(a);
    await new Promise((r) => setTimeout(r, 50));
    expect(readdirSync(dir).filter((f) => f.endsWith('.json.gz'))).toHaveLength(1);

    // "restart" in the same half hour: a new service, the same disk
    const b = rig(guideDiskCopy(dir, () => Date.parse('2026-10-29T15:25:00Z')), '2026-10-29T15:25:00Z');
    const t0 = Date.now();
    const g = await b.svc.guide(s, 24);   // Jellyfin's query has not answered (its gate is still closed)
    expect(Date.now() - t0).toBeLessThan(3000);   // the short rollover wait, not the query
    expect(g[0]!.programs.map((p) => p.id)).toEqual(['old', 'now']);
    expect(b.getPrograms).toHaveBeenCalledTimes(1);
    // the synopsis (not kept on disk) comes from the running query
    const ov = b.svc.overview(s, 'now');
    await tick();
    b.gates[0]!.go();
    expect(await ov).toBe('about now');
  });

  it('a copy that no longer reaches past now is ignored', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'guide-'));
    const d = guideDiskCopy(dir, () => Date.parse('2026-11-05T00:00:00Z'));
    await d.write('u1', { start: 0, end: Date.parse('2026-10-30T00:00:00Z'), items: items as never });
    expect(await d.read('u1')).toBeNull();
  });

  it('keeps only what a guide cell is built from', () => {
    const t = trimProgram({ ...mk('x', 'a', 'b'), IsSports: true, IsNews: false, ImageTags: { Primary: 'z' } } as never);
    expect(t).toEqual({ Id: 'x', ChannelId: 'c1', Name: 'x', StartDate: 'a', EndDate: 'b', IsSports: true });
  });
});

import { describe, expect, it } from 'vitest';
import { Canary, canaryConfigFromEnv, type CanaryOps } from '../../server/src/pipeline/canary';

const cfg = (env: Record<string, string> = {}) => canaryConfigFromEnv({ CANARY: 'on', CANARY_DELETE: 'on', CANARY_EPISODE_TVDB: '81189', CANARY_MOVIE_TMDB: '603', CANARY_POLL_MS: '1', ...env } as never);
const fake = (o: { preexisting?: boolean; tagged?: boolean; importAfter?: number } = {}) => {
  const log: string[] = [];
  let polls = 0;
  const ops: CanaryOps = {
    add: async (k) => (log.push(`add:${k}`), { id: 5, preexisting: !!o.preexisting }),
    search: async (k) => void log.push(`search:${k}`),
    state: async () => (polls++, { queued: polls >= 1, hasFile: polls >= (o.importAfter ?? 3) }),
    tagged: async () => o.tagged ?? true,
    remove: async (k, id) => void log.push(`remove:${k}:${id}`),
  };
  return { ops, log };
};
const mk = (c: ReturnType<typeof cfg>, ops?: CanaryOps, extra = {}) => {
  let t = 0;
  const saved: string[][] = [];
  const audit: string[] = [];
  const k = new Canary(c, { ops, now: () => (t += 10), sleep: async () => undefined, store: { load: () => [], save: (x) => void saved.push(x) }, audit: { add: (e) => void audit.push(e.action) }, ...extra });
  return { k, saved, audit };
};

describe('canary', () => {
  it('is off by default and does nothing', async () => {
    expect(canaryConfigFromEnv({} as never).mode).toBe('off');
    const f = fake();
    const { k } = mk(canaryConfigFromEnv({} as never), f.ops);
    expect(await k.runAll()).toEqual([]);
    expect(f.log).toEqual([]);
  });
  it('dry mode only reports: no add, no search, no delete', async () => {
    const f = fake();
    const { k } = mk(cfg({ CANARY: 'dry' }), f.ops);
    const runs = await k.runAll();
    expect(runs.map((r) => r.outcome)).toEqual(['dry', 'dry']);
    expect(f.log).toEqual([]);
  });
  it('times search, grab and import for an episode and a movie, then removes only what it added; stage p50/p95 reported', async () => {
    const f = fake();
    const { k, audit } = mk(cfg(), f.ops);
    const runs = await k.runAll();
    expect(runs.map((r) => r.outcome)).toEqual(['ok', 'ok']);
    expect(runs[0]!.importedMs).toBeGreaterThan(0);
    expect(f.log).toContain('remove:episode:5');
    expect(f.log).toContain('remove:movie:5');
    expect(audit).toContain('canary.run');
    const s = k.summary() as { stages: Record<string, { imported: { n: number; p50?: number; p95?: number } }>; owned: string[] };
    expect(s.stages.episode!.imported.n).toBe(1);
    expect(s.stages.episode!.imported.p95).toBeGreaterThan(0);
    expect(s.owned).toEqual([]);
  });
  it('two keys: with CANARY_DELETE off the item stays (and stays in the ledger)', async () => {
    const f = fake();
    const { k } = mk(cfg({ CANARY_DELETE: 'off' }), f.ops);
    await k.runAll();
    expect(f.log.some((l) => l.startsWith('remove'))).toBe(false);
    expect((k.summary() as { owned: string[] }).owned.length).toBe(2);
  });
  it('never removes an item that lacks the canary tag', async () => {
    const f = fake({ tagged: false });
    const { k, audit } = mk(cfg(), f.ops);
    await k.runAll();
    expect(f.log.some((l) => l.startsWith('remove'))).toBe(false);
    expect(audit).toContain('canary.cleanup.refused');
  });
  it('an item that already existed is skipped and never touched', async () => {
    const f = fake({ preexisting: true });
    const { k } = mk(cfg(), f.ops);
    const runs = await k.runAll();
    expect(runs.every((r) => r.outcome === 'skipped')).toBe(true);
    expect(f.log.filter((l) => !l.startsWith('add'))).toEqual([]);
  });
  it('a stage that never finishes is a timeout, still cleaned up; a person preparing something postpones it', async () => {
    const f = fake({ importAfter: 1e9 });
    const { k } = mk(cfg({ CANARY_STAGE_TIMEOUT_S: '1' }), f.ops);
    expect((await k.runOne('movie')).outcome).toBe('timeout');
    expect(f.log).toContain('remove:movie:5');
    const g = fake();
    const b = mk(cfg(), g.ops, { busy: () => true });
    expect((await b.k.runOne('movie')).outcome).toBe('skipped');
    expect(g.log).toEqual([]);
  });
});

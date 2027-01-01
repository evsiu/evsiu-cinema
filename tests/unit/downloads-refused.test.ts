// An indexer that lists copies but refuses to hand them out (a free account's few downloads a day are used up). The person was told
// "Not found on your indexers" and nothing looked again once the limit lifted (30 Dec 2026, a friend's server could not get a new show
// that two others could; that friend's own cause is not known, this is the fault found on the way).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOWNLOADS_REFUSED_RUNG, DeadReleaseMemory, ReleasePrefilter, TAKEN_DOWN_RUNG, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { NotFoundBook, REFUSED_FIRST_GAP, REFUSED_WATCH_GAP, REFUSED_WATCH_MS } from '../../server/src/pipeline/search-ladder';
import { notFoundMessage } from '../../server/src/routes/status-notify';
import { SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Show S01E03', noteKey: 'k1' };
const build = () => {
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const { triage } = w.triage({}, { audit: { add: (e) => void audits.push(e) } });
  const cfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const book = new NotFoundBook({ retryMs: [120_000, 600_000, 3_600_000] });
  const pf = new ReleasePrefilter(cfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(cfg), triage, audit: { add: (e) => void audits.push(e) } });
  pf.attach({ ladder: { enabled: true, run: async () => ({ found: false, rungs: ['alt-titles:empty'], ms: 1 }) }, notFound: book });
  return { pf, book, audits };
};
const list = (n: number, over: { nzbStatus?: number; allDead?: boolean }, from = 0) => {
  for (let i = from; i < from + n; i++) w.add(103, { title: `Show.S01E03.2160p.copy${i}-G${i}`, ...over });
};

describe('copies found, downloads refused', () => {
  for (const status of [429, 403]) it(`HTTP ${status} on every copy: says so, names the indexer, stays watched`, async () => {
    list(4, { nzbStatus: status });
    const { pf, book, audits } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out.action).toBe('not-found');
    expect(w.grabbed).toEqual([]);
    expect(out.rungs).toContain(DOWNLOADS_REFUSED_RUNG);
    expect(out.rungs).not.toContain(TAKEN_DOWN_RUNG);
    expect((audits.find((a) => a.action === 'release.prefilter.not-found')?.detail?.downloadsRefused as string[]).length).toBe(1);
    expect(book.watched().map((r) => r.key)).toEqual(['k1']);
  });

  it('a second search while the refusal is remembered says the same, without asking for the files again', async () => {
    list(3, { nzbStatus: 429 });
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    const asked = w.nzbFetches;
    const again = await pf.searchAndGrab({ ...REQ, itemId: 103 });
    expect(again.rungs).toContain(DOWNLOADS_REFUSED_RUNG);
    expect(w.nzbFetches).toBe(asked);
  });

  it('every copy really gone: still "taken down"', async () => {
    list(4, { allDead: true });
    const out = await build().pf.searchAndGrab(REQ);
    expect(out.rungs).toContain(TAKEN_DOWN_RUNG);
    expect(out.rungs).not.toContain(DOWNLOADS_REFUSED_RUNG);
  });

  it('nothing listed: still plain not found', async () => {
    const out = await build().pf.searchAndGrab(REQ);
    expect(out.rungs).not.toContain(DOWNLOADS_REFUSED_RUNG);
  });
});

describe('when it is asked again', () => {
  it('after 35 min, then every 3 h for a week: never every few minutes, which would use up the same allowance', () => {
    let now = 0;
    const book = new NotFoundBook({ retryMs: [120_000, 600_000, 3_600_000] }, undefined, () => now);
    book.note('k', [DOWNLOADS_REFUSED_RUNG]);
    now = 130_000; expect(book.retryDue('k')).toBe(false);
    now = REFUSED_FIRST_GAP; expect(book.retryDue('k')).toBe(true);
    let tries = 0;
    for (; now < REFUSED_WATCH_MS + 86_400_000; now += 300_000) if (book.retryDue('k')) { book.note('k', [DOWNLOADS_REFUSED_RUNG]); tries++; }
    expect(tries).toBeGreaterThan(50);
    expect(tries).toBeLessThanOrEqual(Math.ceil(REFUSED_WATCH_MS / REFUSED_WATCH_GAP) + 1);
    expect(book.retryDue('k')).toBe(false);
  });
});

describe('what the person reads', () => {
  it('says copies exist and the indexer refuses them; the other answers keep their words', () => {
    expect(notFoundMessage(['alt-titles:empty', DOWNLOADS_REFUSED_RUNG])).toMatch(/^Copies of this were found, but your indexer is refusing downloads right now/);
    expect(notFoundMessage([TAKEN_DOWN_RUNG])).toMatch(/taken down/);
    expect(notFoundMessage([])).toMatch(/^Not found on your indexers right now/);
  });
});

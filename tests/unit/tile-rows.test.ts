// A tile's page never waits for its slowest list (24 Dec 2026: Crunchyroll stayed grey for 25 s while its film series were worked out)
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '../../shared/types';
import { LiveCatalog } from '../../server/src/catalog/catalog';
import { arrivingRows, readRow, type CollectionAnswer } from '../../web/src/pages/tileRows';

const row = (id: string): Row => ({ id, title: id, layout: 'poster', items: [] });
const after = (ms: number, ...ids: string[]) => new Promise<Row[]>((r) => setTimeout(() => r(ids.map(row)), ms));
const ids = (rows: Row[]) => rows.map((r) => r.id).join(' ');
const run = async (own: Promise<Row[]>[], series: Promise<Row[]> | null, lead: Row[] = []) => {
  const shows: string[] = [];
  const t0 = Date.now();
  let first = 0;
  const rows = await arrivingRows({ lead, own, series, togetherMs: 40, seriesMs: 80, show: (r) => { first ||= Date.now() - t0; shows.push(ids(r)); } });
  return { rows: ids(rows), shows, first, ms: Date.now() - t0 };
};

describe('a tile page’s rows', () => {
  it('quick answers come as one page, in the page’s order whatever order they landed in', async () => {
    expect(await run([after(15, 'a'), after(1, 'b')], after(5, 's'), [row('svc')])).toMatchObject({ rows: 'svc a b s', shows: [] });
  });
  it('slow film series: the page shows without them, and they join at the end', async () => {
    expect(await run([after(1, 'a'), after(2, 'b')], after(80, 's'))).toMatchObject({ rows: 'a b s', shows: ['a b'] });
  });
  it('film series that take far too long are left out, not waited for', async () => {
    const r = await run([after(1, 'a')], after(600, 's'));
    expect(r).toMatchObject({ rows: 'a', shows: ['a'] });
    expect(r.ms).toBeLessThan(400);
  });
  it('one slow list of its own joins under the rows already there, and the series stay below it', async () => {
    expect(await run([after(90, 'slow'), after(1, 'b')], after(60, 's'))).toMatchObject({ rows: 'b slow s', shows: ['b', 'b slow'] });
  });
  it('a failed list is skipped; nothing at all is an empty page, not an endless one', async () => {
    expect(await run([Promise.reject(new Error('x')), after(1, 'b')], Promise.reject(new Error('y')))).toMatchObject({ rows: 'b' });
    const r = await run([after(60)], after(600, 's'));
    expect(r).toMatchObject({ rows: '', shows: [] });
    expect(r.ms).toBeLessThan(130);
  });
});

// 25 Dec 2026, 00:57: the Christmas page waited 12 s and said "Not enough titles", because its lists were still being built
describe('one list of a tile’s page', () => {
  const full: CollectionAnswer = { row: { ...row('xmas'), items: Array.from({ length: 5 }, () => ({ title: {} })) as Row['items'] } };
  const asked = async (answers: (CollectionAnswer | Error)[]) => {
    let n = 0;
    const r = await readRow(async () => {
      const a = answers[Math.min(n++, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a;
    }, { waitMs: 1, tries: 3 });
    return { rows: ids(r.rows), unfinished: r.unfinished, n };
  };
  it('still being built, or failed: asked again until it is there', async () => {
    expect(await asked([{ row: null, partial: true }, new Error('503'), full])).toEqual({ rows: 'xmas', unfinished: false, n: 3 });
  });
  it('a finished answer with too few titles is believed at once', async () => {
    expect(await asked([{ row: row('short'), partial: false }])).toEqual({ rows: '', unfinished: false, n: 1 });
  });
  it('never a real answer: says so, instead of "not enough titles"', async () => {
    expect(await asked([{ row: null, partial: true }])).toEqual({ rows: '', unfinished: true, n: 3 });
  });
});

describe('the season pages are built ahead of the first visit', () => {
  afterEach(() => vi.useRealTimers());
  it('on Christmas Day, every Christmas list at the length the page asks for, grown-ups and kids', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T07:57:00Z') });
    const read: string[] = [];
    const svc = { row: async (id: string, o: { limit: number; kids?: boolean }) => void read.push(`${id} ${o.limit}${o.kids ? ' kids' : ''}`) };
    await LiveCatalog.prototype.warmSeasonal.call({ collections: svc } as unknown as LiveCatalog, ['PG']);
    expect(read).toEqual(expect.arrayContaining(['christmas', 'christmas-all', 'christmas-family', 'christmas-romance'].map((id) => `${id} 100`)));
    expect(read).toContain('christmas-family 100 kids');
    expect(read.findIndex((x) => x.includes(' 100'))).toBeGreaterThan(read.findLastIndex((x) => x.includes(' 20')));
  });
});

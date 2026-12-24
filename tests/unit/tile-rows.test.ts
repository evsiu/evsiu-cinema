// A tile's page never waits for its slowest list (24 Dec 2026: Crunchyroll stayed grey for 25 s while its film series were worked out)
import { describe, expect, it } from 'vitest';
import type { Row } from '../../shared/types';
import { arrivingRows } from '../../web/src/pages/tileRows';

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

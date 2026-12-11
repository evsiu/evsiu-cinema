// The first "a24" after a deploy lost Hereditary and Midsommar (11 Dec): a cold Wikidata query ran past its 4 s limit, the failure was
// kept as an empty studio for ten minutes and the answers lived only in memory.
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Wikidata } from '../../server/src/upstream/wikidata';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
describe('Wikidata studio lists', () => {
  it('a failure is null (asked again), an answer is kept on disk across restarts', async () => {
    let fail = true;
    let calls = 0;
    const f = (async (url: string) => {
      calls++;
      if (fail) throw new Error('timeout');
      if (String(url).includes('wbsearchentities')) return ok({ search: [{ id: 'Q1', label: 'A24', description: 'American film distribution company' }] });
      return ok({ results: { bindings: [{ m: { value: '493922' } }, { m: { value: '530385' } }] } });
    }) as unknown as typeof fetch;
    let now = 1_000_000;
    const file = join(mkdtempSync(join(tmpdir(), 'wd-')), 'wd.json');
    const wd = new Wikidata(f, () => now, file);
    expect(await wd.studioTitles('A24')).toBeNull();
    fail = false;
    expect(await wd.studioTitles('A24')).toBeNull(); // within a minute of the failure
    now += 61_000;
    expect((await wd.studioTitles('A24'))?.map((x) => x.tmdbId)).toEqual([493922, 530385]);
    const n = calls;
    const again = new Wikidata(f, () => now, file);
    expect((await again.studioTitles('a24'))?.length).toBe(2);
    expect(calls).toBe(n);
  });
});

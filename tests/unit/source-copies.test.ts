import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IptvOrg, iptvConfigFromEnv } from '../../server/src/live/iptvorg';
import { COPY_MAX_AGE_MS, SourceCopies, withRetry } from '../../server/src/live/sourcecopy';

const tmp = () => mkdtempSync(join(tmpdir(), 'src-copy-'));
const rows = (n: number, tag = 'r') => Array.from({ length: n }, (_, i) => ({ id: `${tag}${i}` }));
const fail = async (): Promise<never> => { throw new Error('HTTP 503'); };

describe('the last good copy of a channel list', () => {
  it('a list that is down for a moment is simply asked again', async () => {
    let n = 0;
    expect(await withRetry(async () => { if (++n < 3) throw new Error('HTTP 503'); return n; }, [1, 1])).toBe(3);
    await expect(withRetry(fail, [1])).rejects.toThrow('503');
  });
  it('a list that stays down is replaced by its last good answer, also after a restart', async () => {
    const dir = tmp();
    await new SourceCopies(dir, [], () => undefined).rows('A', async () => rows(4));
    const said: string[] = [];
    const later = new SourceCopies(dir, [1], (m) => said.push(m));
    expect(await later.rows('A', fail)).toEqual(rows(4));
    expect(said.join()).toMatch(/A: HTTP 503; using its list of .* \(4 rows\)/);
    await expect(later.rows('B', fail)).rejects.toThrow('503'); // never read: nothing to fall back on, and never another list's rows
  });
  it('an empty list or one cut short does not replace the good one; a list that really changed does', async () => {
    const c = new SourceCopies(tmp(), [], () => undefined);
    await c.rows('A', async () => rows(10));
    expect(await c.rows('A', async () => [])).toHaveLength(10);
    expect(await c.rows('A', async () => rows(4))).toHaveLength(10);
    expect(await c.rows('A', async () => rows(6, 'new'))).toEqual(rows(6, 'new'));
    expect(await c.rows('A', fail)).toEqual(rows(6, 'new'));
  });
  it('a copy that got too old is not used any more', async () => {
    let now = 1_000;
    const c = new SourceCopies(tmp(), [], () => undefined, () => now);
    await c.rows('A', async () => rows(10));
    now += COPY_MAX_AGE_MS + 1;
    await expect(c.rows('A', fail)).rejects.toThrow('503');
    expect(await c.rows('A', async () => rows(2))).toHaveLength(2); // a list that shrank for good is believed from then on
  });
});

describe('a sweep while a source is down (27 Dec 2026: Free-TV answered 503 and about 180 channels went)', () => {
  const extra = 'https://lists.test/free.m3u8';
  const cfg = { enabled: true, countries: ['US'], languages: [], excludeCategories: [], maxChannels: 50, selfUrl: 'http://c:1', refreshHours: 24, epgUrls: [], extraPlaylists: [extra], pluto: true, probe: false };
  const web = (down: () => boolean) => (async (u: string) => {
    const url = String(u);
    if (/\/channels\.json$/.test(url) && url.startsWith('https://db.test')) return Response.json([{ id: 'Plain.us', name: 'Plain News', country: 'US', categories: ['news'] }]);
    if (url.endsWith('/streams.json')) return Response.json([{ channel: 'Plain.us', url: 'https://o.test/plain.m3u8', quality: '720p' }]);
    if (down()) return new Response('busy', { status: 503 });
    if (url === extra) return new Response('#EXTM3U\n#EXTINF:-1 tvg-id="RTE.ie" tvg-country="US" group-title="News",Harbour News\nhttps://o.test/harbour.m3u8\n');
    if (url.includes('api.pluto.tv')) return Response.json([{ _id: 'abc123abc123abc123abc123', name: 'Quiet Rivers', slug: 'quiet-rivers', category: 'Movies', isStitched: true }]);
    if (url.includes('SamsungTVPlus')) return Response.json({ regions: { us: { channels: { US1: { name: 'Night Trains', group: 'Movies' } } } } });
    return Response.json([]);
  }) as unknown as typeof fetch;
  const names = (o: IptvOrg) => [...o.playlist().matchAll(/^#EXTINF.*,(.*)$/gm)].map((m) => m[1]).sort();

  it('keeps the channels of every list that is down', async () => {
    const dir = tmp();
    let down = false;
    const org = new IptvOrg(cfg, dir, 'k', web(() => down), 'https://db.test');
    await org.refresh();
    const all = ['Harbour News', 'Night Trains', 'Plain News', 'Quiet Rivers'];
    expect(names(org)).toEqual(all);
    down = true;
    await org.refresh();
    expect(names(org)).toEqual(all);
    const restarted = new IptvOrg(cfg, dir, 'k', web(() => down), 'https://db.test');
    await restarted.refresh();
    expect(names(restarted)).toEqual(all);
  });
  it('the real settings ask a failed list again', () => {
    expect(iptvConfigFromEnv({ IPTV_ORG: 'on' }, 3000).retryWaitsMs?.length).toBeGreaterThan(0);
  });
});

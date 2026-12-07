import { describe, expect, it } from 'vitest';
import { MemoryHealNotes, type ArticleProber, type BlocklistArr, type ProbeResult } from '../../server/src/pipeline/blocklist-audit';
import { formatTable, parseAltmountYaml, parseArgs, parseArrConfigXml, resolveConfig, runTruth } from '../../server/src/pipeline/blocklist-truth';
import { FakeArr } from './pipeline-fakes';

const T0 = Date.parse('2026-11-02T08:00:00Z');
const res = (verdict: ProbeResult['verdict'], reason = 'r'): ProbeResult => ({ verdict, reason, segments: 100, missing: verdict === 'dead' ? 100 : 0, errors: 0, par2: 1, longestRun: 0, bodyChecked: 3, bodyBad: 0, strategy: 'prowlarr-search' });

describe('blocklist-truth CLI core', () => {
  const inst: BlocklistArr[] = [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }];
  const world = () => {
    const arr = new FakeArr(() => T0);
    arr.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: false, runtime: 22 });
    const add = (id: number, title: string, message: string) => arr.blocklist.push({ id, sourceTitle: title, indexer: 'nzbgeek', message, date: new Date(T0 - id * 1000).toISOString(), seriesId: 1, episodeIds: [11] });
    add(1, 'alive.rel', 'fast-fail segment check failed');
    add(2, 'dead.rel', 'fast-fail segment check failed');
    add(3, 'pw.rel', 'password protected');
    add(4, 'manual.rel', 'Manually marked as failed');
    const verdicts: Record<string, ProbeResult> = { 'alive.rel': res('alive'), 'dead.rel': res('dead'), 'manual.rel': res('alive') };
    const asked: string[] = [];
    const prober: ArticleProber = { probe: async (e) => (asked.push(e.sourceTitle ?? ''), verdicts[e.sourceTitle ?? ''] ?? null) };
    return { arr, prober, asked };
  };

  it('is read-only by default and skips hard facts and un-noted manual failures', async () => {
    const w = world();
    const rows = await runTruth({ instances: inst, fetchImpl: w.arr.fetch, prober: w.prober }, { apply: false, json: false, includeManual: false });
    expect(rows.map((r) => [r.title, r.verdict])).toEqual([['alive.rel', 'alive'], ['dead.rel', 'dead'], ['pw.rel', 'skipped'], ['manual.rel', 'skipped']]);
    expect(w.arr.blocklist).toHaveLength(4);
    expect(w.arr.calls.some((c) => c.startsWith('DELETE') || c.startsWith('POST'))).toBe(false);
    expect(w.asked).toEqual(['alive.rel', 'dead.rel']);
  });

  it('--apply un-blocklists only the alive ones and triggers a search; --include-manual probes manual rows', async () => {
    const w = world();
    const notes = new MemoryHealNotes();
    const rows = await runTruth({ instances: inst, fetchImpl: w.arr.fetch, prober: w.prober, notes }, { apply: true, json: false, includeManual: true });
    expect(w.arr.blocklist.map((b) => b.id).sort()).toEqual([2, 3]);
    expect(w.arr.commands).toEqual([{ name: 'EpisodeSearch', episodeIds: [11] }, { name: 'EpisodeSearch', episodeIds: [11] }]);
    expect(rows.filter((r) => r.applied).map((r) => r.title)).toEqual(['alive.rel', 'manual.rel']);
  });

  it('--only filters, the table lists title / indexer / segments / verdict / reason, and the summary counts', async () => {
    const w = world();
    const rows = await runTruth({ instances: inst, fetchImpl: w.arr.fetch, prober: w.prober }, { apply: false, json: false, includeManual: false, only: /dead/ });
    expect(rows).toHaveLength(1);
    const t = formatTable(rows);
    expect(t).toMatch(/title\s+indexer\s+segs\s+missing\s+verdict\s+reason/);
    expect(t).toMatch(/dead\.rel\s+nzbgeek\s+100\s+100\s+dead/);
    expect(t).toMatch(/1 entries: 0 alive, 1 dead/);
    expect(JSON.parse(JSON.stringify(rows))[0]).toMatchObject({ verdict: 'dead', segments: 100, missing: 100 });
  });
});

describe('blocklist-truth config discovery', () => {
  it('reads arr config.xml and AltMount config.yaml', () => {
    expect(parseArrConfigXml('<Config><Port>8990</Port><UrlBase>/tv</UrlBase><ApiKey>abc123</ApiKey></Config>')).toEqual({ apiKey: 'abc123', port: 8990, urlBase: '/tv' });
    const yaml = ['webdav:', '  port: 8080', 'providers:', '  - name: main', '    host: news.example.com', '    port: 563', '    username: "me"', '    password: \'pw!\'', '    tls: true', 'log:', '  level: info'].join('\n');
    expect(parseAltmountYaml(yaml)).toEqual({ host: 'news.example.com', port: 563, user: 'me', pass: 'pw!', tls: true });
    expect(parseAltmountYaml('log: x')).toBeNull();
  });
  it('resolves keys from files, env wins, NNTP from env or AltMount yaml', () => {
    const files: Record<string, string> = { '/s.xml': '<Config><Port>1111</Port><ApiKey>skey</ApiKey></Config>', '/a.yaml': 'providers:\n  - host: h.example\n    port: 119\n    username: u\n    password: p\n    tls: false\n' };
    const read = (p: string) => files[p];
    const r = resolveConfig({ RADARR_API_KEY: 'rkey', RADARR_URL: 'http://nas:7878/' }, { 'sonarr-config': '/s.xml', 'altmount-config': '/a.yaml' }, read);
    expect(r.instances.map((i) => [i.name, i.e.url, i.e.apiKey])).toEqual([['sonarr', 'http://127.0.0.1:1111', 'skey'], ['radarr', 'http://nas:7878', 'rkey']]);
    expect(r.nntp).toMatchObject({ host: 'h.example', port: 119, user: 'u', pass: 'p', tls: false, maxConns: 6 });
    expect(resolveConfig({ SONARR_API_KEY: 'k', NNTP_HOST: 'e.example', NNTP_USER: 'x', NNTP_PASS: 'y' }, {}).nntp.host).toBe('e.example');
    expect(() => resolveConfig({}, {})).toThrow(/API key/);
    expect(() => resolveConfig({ SONARR_API_KEY: 'k' }, {})).toThrow(/NNTP credentials/);
  });
  it('parses flags', () => {
    const a = parseArgs(['--apply', '--json', '--only', 'avatar', '--limit', '5', '--sonarr-config', '/x.xml']);
    expect(a.opts).toMatchObject({ apply: true, json: true, limit: 5 });
    expect(a.opts.only?.test('Avatar')).toBe(true);
    expect(a.flags['sonarr-config']).toBe('/x.xml');
  });
});

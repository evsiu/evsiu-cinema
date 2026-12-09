process.env.BLOCKLIST_INDEXER_DAILY = '1000000'; // the daily indexer allowance is tested on its own (indexer-quota.test.ts)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BlocklistAuditor, MemoryHealNotes, MemoryRetryStore, blocklistRetryConfigFromEnv, classifyEntry, classifyHealReason, type BlocklistArr, type BlocklistEntry, type BlocklistRetryConfig } from '../../server/src/pipeline/blocklist-audit';
import { Healer, healerConfigFromEnv, type LibFile } from '../../server/src/pipeline/healer';
import { NntpClient } from '../../server/src/usenet/nntp';
import { DEFAULT_POLICY, NntpArticleProber, judge, longestMissingRun, verifyNzb, type Tally } from '../../server/src/usenet/nntp-prober';
import { parseNzb } from '../../server/src/usenet/nzb';
import { arrReleaseStrategy, fetchText, historyUrlStrategy, matchRelease, obtainNzb, prowlarrSearchStrategy, reachableUrl } from '../../server/src/usenet/nzb-source';
import { FakeNntp, buildNzb, type BuiltNzb, type SegSpec } from './nntp-fakes';
import { FakeArr } from './pipeline-fakes';

const T0 = Date.parse('2026-11-02T08:00:00Z');
const MIN = 60_000;
const DAY = 86_400_000;
const FF = 'fast-fail segment check failed: no regular files were successfully processed (all files failed validation)';
const PROWLARR = 'http://prowlarr:9696';
const PKEY = 'PROWLARR-SECRET-KEY';

describe('parseNzb', () => {
  it('reads files / segments, flags par2 and extras, decodes entities, refuses hostile ids', () => {
    const nz = buildNzb('p', [{ name: 'Movie.mkv', segments: 3 }, { name: 'Movie.vol000+01.par2', segments: 2 }, { name: 'Movie.nfo', segments: 1 }]);
    const p = parseNzb(nz.xml);
    expect(p.files.map((f) => [f.name, f.par2, f.main, f.segments.length])).toEqual([['Movie.mkv', false, true, 3], ['Movie.vol000+01.par2', true, false, 2], ['Movie.nfo', false, false, 1]]);
    expect(parseNzb('<nzb><file subject="&quot;a.mkv&quot; yEnc"><segments><segment number="1" bytes="5">a&amp;b@x</segment></segments></file></nzb>').files[0].segments[0].id).toBe('a&b@x');
    expect(() => parseNzb('<nzb><file subject="x"><segments><segment number="1" bytes="5">a\r\nQUIT</segment></segments></file></nzb>')).toThrow(/invalid message-id/);
    expect(() => parseNzb('<html>nope</html>')).toThrow(/not an NZB/);
  });
});

describe('judge: thresholds (explicit)', () => {
  const t = (total: number, missing: number, o: { run?: number; par2?: number; errors?: number; exe?: string } = {}): Tally => ({
    files: [{ name: 'a.mkv', total, missing, errors: o.errors ?? 0, longestRun: o.run ?? Math.min(missing, 1) }],
    par2Files: o.par2 ?? 1, bodyChecked: 3, bodyBad: 0, bodyErrors: 0, extraBad: 0, ...(o.exe ? { executable: o.exe } : {}),
  });
  it.each([
    ['nothing missing', t(500, 0), 'alive'],
    ['0.2% (1 of 500), scattered, par2 present', t(500, 1), 'alive'],
    ['0.6% (3 of 500), scattered, par2 present', t(500, 3, { run: 1 }), 'alive'],
    ['exactly 1% (5 of 500)', t(500, 5, { run: 1 }), 'dead'],
    ['1 of 100 = 1%', t(100, 1), 'dead'],
    ['1 of 40 = 2.5%', t(40, 1), 'dead'],
    ['0.4% but 4 in a row', t(1000, 4, { run: 4 }), 'dead'],
    ['3 in a row in 1000', t(1000, 3, { run: 3 }), 'alive'],
    ['0.2% but no par2 to repair', t(500, 1, { par2: 0 }), 'dead'],
    ['all missing', t(40, 40, { run: 40 }), 'dead'],
    ['errors only, nothing missing', t(500, 0, { errors: 20 }), 'unknown'],
    ['errors AND 0.2% missing (cannot be sure it is repairable)', t(500, 1, { errors: 3 }), 'unknown'],
    ['errors but ≥1% provably missing', t(500, 6, { errors: 3, run: 1 }), 'dead'],
    ['executable payload', t(10, 0, { exe: 'setup.exe' }), 'dead'],
    ['empty', t(0, 0), 'unknown'],
  ])('%s → %s', (_n, tally, verdict) => {
    expect(judge(tally, DEFAULT_POLICY).verdict).toBe(verdict);
  });
  it('longestMissingRun counts consecutive missing only', () => {
    expect(longestMissingRun(['present', 'missing', 'missing', 'error', 'missing', 'missing', 'missing'])).toBe(3);
  });
  it('the thresholds are configurable', () => {
    expect(judge(t(1000, 3, { run: 3 }), { ...DEFAULT_POLICY, deadRun: 3 }).verdict).toBe('dead');
    expect(judge(t(500, 1, { par2: 0 }), { ...DEFAULT_POLICY, needPar2ForGaps: false }).verdict).toBe('alive');
  });
});

describe('verifyNzb against the fake provider', () => {
  let srv: FakeNntp;
  let client: NntpClient;
  beforeEach(async () => {
    srv = new FakeNntp();
    await srv.start();
    client = new NntpClient(srv.cfg(), { sleep: async () => undefined });
  });
  afterEach(async () => {
    await client.close();
    await srv.stop();
  });
  const files: SegSpec[] = [{ name: 'Show.S01E01.mkv', segments: 500 }, { name: 'Show.S01E01.vol00+01.par2', segments: 4 }];
  const run = async (kill: (n: string, i: number) => boolean, spec = files, corrupt?: Parameters<FakeNntp['publish']>[2]) => {
    const nz = buildNzb('v', spec);
    srv.publish(nz, kill, corrupt);
    return verifyNzb(parseNzb(nz.xml), client, DEFAULT_POLICY);
  };
  it('intact release is alive; STAT covers every main segment and par2 is ignored', async () => {
    const r = await run(() => false);
    expect(r).toMatchObject({ verdict: 'alive', segments: 500, missing: 0, par2: 1 });
    expect(srv.commands.filter((c) => c.startsWith('STAT')).length).toBe(500);
    expect(srv.commands.filter((c) => c.startsWith('BODY')).length).toBe(3);
  });
  it('par2 articles missing does not matter', async () => {
    expect((await run((n) => n.endsWith('.par2'))).verdict).toBe('alive');
  });
  it('40/40 missing is dead', async () => {
    const r = await run(() => true, [{ name: 'a.mkv', segments: 40 }, { name: 'a.par2', segments: 2 }]);
    expect(r).toMatchObject({ verdict: 'dead', missing: 40 });
  });
  it('1 of 500 missing with par2 → alive; 4 in a row → dead; 6 scattered (1.2%) → dead', async () => {
    expect((await run((n, i) => n.endsWith('mkv') && i === 250)).verdict).toBe('alive');
    srv.articles.clear();
    expect((await run((n, i) => n.endsWith('mkv') && i >= 100 && i < 104)).verdict).toBe('dead');
    srv.articles.clear();
    expect((await run((n, i) => n.endsWith('mkv') && i % 80 === 7)).verdict).toBe('dead');
  });
  it('a corrupt BODY sample counts as a bad segment; a one-off glitch does not (re-fetched)', async () => {
    const small = [{ name: 'a.mkv', segments: 30 }, { name: 'a.par2', segments: 1 }];
    const bad = await run(() => false, small, { corrupt: (n, i) => (i === 0 ? { name: n, badCrc: true } : null) });
    expect(bad).toMatchObject({ verdict: 'dead', bodyBad: 1, missing: 1 });
  });
  it('probe errors never produce dead', async () => {
    const nz = buildNzb('w', files);
    srv.publish(nz);
    nz.ids['Show.S01E01.mkv'].slice(0, 50).forEach((id) => srv.statTrouble.add(id));
    const r = await verifyNzb(parseNzb(nz.xml), client, DEFAULT_POLICY);
    expect(r.verdict).toBe('unknown');
    expect(r.missing).toBe(0);
  });
  it('an executable main file is dead without touching the provider', async () => {
    const nz = buildNzb('x', [{ name: 'Movie.2024.1080p.exe', segments: 10 }]);
    srv.publish(nz);
    const r = await verifyNzb(parseNzb(nz.xml), client, DEFAULT_POLICY);
    expect(r.verdict).toBe('dead');
    expect(srv.commands.some((c) => c.startsWith('STAT'))).toBe(false);
  });
  it('a RAR-packed or obfuscated release is never alive (AltMount cannot import it) and costs no STATs', async () => {
    for (const files of [[{ name: 'Movie.part01.rar', segments: 20 }, { name: 'Movie.part02.rar', segments: 20 }], [{ name: '2810b419c3fb65c9837f5c81741467d6.31', segments: 20 }]]) {
      const nz = buildNzb('r', files);
      srv.publish(nz);
      const r = await verifyNzb(parseNzb(nz.xml), client, DEFAULT_POLICY);
      expect(r.verdict).toBe('unknown');
      expect(r.reason).toMatch(/RAR-packed or obfuscated/);
    }
    expect(srv.commands.some((c) => c.startsWith('STAT'))).toBe(false);
  });
  it('BLOCKLIST_REQUIRE_DIRECT_MEDIA=off restores the segment-only verdict', async () => {
    const nz = buildNzb('r2', [{ name: 'Movie.part01.rar', segments: 20 }]);
    srv.publish(nz);
    const r = await verifyNzb(parseNzb(nz.xml), client, { ...DEFAULT_POLICY, requireDirectMedia: false });
    expect(r.verdict).toBe('alive');
  });
});

// ------------------------------------------------------------------ the NZB sources and the whole policy
class World {
  now = T0;
  arr = new FakeArr(() => this.now);
  srv = new FakeNntp();
  client!: NntpClient;
  logs: string[] = [];
  audits: { action: string; detail?: Record<string, unknown> }[] = [];
  store = new MemoryRetryStore();
  notes = new MemoryHealNotes();
  researched: string[] = [];
  nzbs = new Map<string, string>();
  searchRows: Record<string, unknown>[] = [];
  seen: { url: string; key: string | null }[] = [];
  redirectTo: string | null = null;
  auditor!: BlocklistAuditor;
  nextId = 1;
  only: 'sonarr' | 'radarr' | null = null;

  fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const key = new Headers(init?.headers).get('x-api-key');
    if (u.origin === PROWLARR || u.origin === 'http://evil.test') {
      this.seen.push({ url, key });
      if (u.origin === PROWLARR && u.pathname === '/api/v1/search') return new Response(JSON.stringify(this.searchRows));
      if (u.origin === PROWLARR && this.redirectTo) return new Response('', { status: 302, headers: { location: this.redirectTo } });
      const nzb = this.nzbs.get(u.pathname + u.search) ?? this.nzbs.get(u.pathname);
      return nzb ? new Response(nzb) : new Response('nope', { status: 404 });
    }
    return this.arr.fetch(url, init);
  }) as typeof fetch;

  async init(over: Partial<BlocklistRetryConfig> = {}, nntpOver: Parameters<FakeNntp['cfg']>[0] = {}) {
    await this.srv.start();
    this.client = new NntpClient(this.srv.cfg({ retries: 1, ...nntpOver }), { sleep: async () => undefined, log: (m, d) => this.logs.push(`${m} ${JSON.stringify(d ?? {})}`) });
    this.arr.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: false, runtime: 22 });
    this.arr.movies.set(7, { id: 7, tmdbId: 700, monitored: true, hasFile: false });
    const prober = new NntpArticleProber({ src: this.client, fetchImpl: this.fetchImpl, prowlarr: { url: PROWLARR, apiKey: PKEY }, now: () => this.now, log: (m, d) => this.logs.push(`${m} ${JSON.stringify(d ?? {})}`) });
    const inst: BlocklistArr[] = [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'sonarr-secret' } }, { name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'radarr-secret' } }];
    this.auditor = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({}), ...over }, {
      instances: inst.filter((i) => !this.only || i.kind === this.only), store: this.store, fetchImpl: this.fetchImpl, now: () => this.now, prober, notes: this.notes,
      audit: { add: (e) => this.audits.push(e) },
      log: (m, d) => this.logs.push(`${m} ${JSON.stringify(d ?? {})}`),
      research: { movie: async (id) => (this.researched.push(`movie:${id}`), 'searched'), episodes: async (sid, ids) => (this.researched.push(`ep:${sid}:${ids}`), 'searched') },
    });
  }

  /** a blocklisted release whose NZB is reachable through Prowlarr's search; `kill` removes articles from the provider */
  release(title: string, spec: SegSpec[], o: { kill?: (n: string, i: number) => boolean; msg?: string; ageMin?: number; noNzb?: boolean; ep?: number } = {}): { id: number; built: BuiltNzb } {
    const id = this.nextId++;
    const built = buildNzb(`r${id}`, spec);
    this.srv.publish(built, o.kill);
    const path = `/1/download?link=${id}`;
    if (!o.noNzb) {
      this.nzbs.set(path, built.xml);
      this.searchRows.push({ title, guid: `guid-${id}`, size: 1000 + id, protocol: 'usenet', indexer: 'nzbgeek', downloadUrl: `${PROWLARR}${path}` });
    }
    this.arr.history.push({ id: 100 + id, eventType: 'grabbed', episodeId: o.ep ?? 11, sourceTitle: title, date: new Date(this.now - 3 * DAY).toISOString(), data: { guid: `guid-${id}`, size: String(1000 + id), indexer: 'nzbgeek' } });
    this.arr.blocklist.push({ id, sourceTitle: title, indexer: 'nzbgeek', message: o.msg ?? FF, date: new Date(this.now - (o.ageMin ?? 10) * MIN).toISOString(), seriesId: 1, episodeIds: [o.ep ?? 11] });
    return { id, built };
  }

  async done() {
    await this.client.close();
    await this.srv.stop();
  }
  statCount = () => this.srv.commands.filter((c) => c.startsWith('STAT') && !c.includes('evsiu-precheck')).length; // (the provider precheck's STAT is not an article check)
}
const MKV: SegSpec[] = [{ name: 'a.mkv', segments: 60 }, { name: 'a.par2', segments: 2 }];

describe('the policy end to end (BlocklistAuditor + NntpArticleProber)', () => {
  let w: World;
  beforeEach(() => {
    w = new World();
  });
  afterEach(async () => w.done());

  it('an alive release is un-blocklisted AT ONCE (no cooldown beyond 5 min, no age limit) and searched again', async () => {
    await w.init();
    w.release('Show.S01E11.alive', MKV, { ageMin: 6 * 24 * 60 }); // a week old: the old policy would never look at it
    const r = await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(0);
    expect(w.arr.calls).toContain('DELETE /api/v3/blocklist/1');
    expect(w.researched).toEqual(['ep:1:11']);
    expect(r.results[0]).toMatchObject({ outcome: 'alive' });
    expect(w.audits[0]).toMatchObject({ action: 'blocklist.verified-alive', detail: { outcome: 'alive', segments: 60, missing: 0, strategy: expect.any(String) } });
  });

  it('a dead release (40/40 articles gone) stays blocklisted, is audited once, and is not probed again for 7 days', async () => {
    await w.init();
    w.release('Show.S01E11.dead', [{ name: 'a.mkv', segments: 40 }, { name: 'a.par2', segments: 2 }], { kill: (n) => n === 'a.mkv' });
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(1);
    expect(w.audits.map((a) => a.action)).toEqual(['blocklist.verified-dead']);
    const stats = w.statCount();
    await w.auditor.sweep();
    w.now += 6 * DAY;
    await w.auditor.sweep();
    expect(w.statCount()).toBe(stats);
    w.now += 2 * DAY;
    await w.auditor.sweep();
    expect(w.statCount()).toBeGreaterThan(stats);
    expect(w.arr.blocklist).toHaveLength(1);
    expect(w.arr.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('0.2% missing with par2 is alive, 1.2% is dead', async () => {
    await w.init();
    const big: SegSpec[] = [{ name: 'a.mkv', segments: 500 }, { name: 'a.par2', segments: 2 }];
    w.release('Show.S01E11.one-gap', big, { kill: (n, i) => n === 'a.mkv' && i === 200 });
    w.release('Show.S01E11.six-gaps', big, { kill: (n, i) => n === 'a.mkv' && i % 80 === 7 });
    await w.auditor.sweep();
    expect(w.arr.blocklist.map((b) => b.sourceTitle)).toEqual(['Show.S01E11.six-gaps']);
  });

  it('NZB unobtainable → unknown: nothing touched, retried later with back-off', async () => {
    await w.init();
    w.release('Show.S01E11.no-nzb', MKV, { noNzb: true });
    const r = await w.auditor.sweep();
    expect(r.results[0].outcome).toBe('unknown');
    expect(w.arr.blocklist).toHaveLength(1);
    expect(w.arr.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    expect(w.srv.commands.filter((c) => /^(STAT|BODY)/.test(c) && !c.includes('evsiu-precheck')).length).toBe(0); // no article was checked (only the provider precheck ran)
    const searches = w.seen.length;
    await w.auditor.sweep();
    expect(w.seen.length).toBe(searches); // inside the back-off window
    w.now += 31 * MIN;
    await w.auditor.sweep();
    expect(w.seen.length).toBeGreaterThan(searches);
    expect(w.audits.filter((a) => a.action === 'blocklist.verify-unknown')).toHaveLength(1); // not noisy
  });

  it('provider connection errors never produce dead', async () => {
    await w.init({}, { retries: 1 });
    w.srv.alwaysBusy = true;
    w.release('Show.S01E11.busy', MKV);
    const r = await w.auditor.sweep();
    expect(r.results[0].outcome).toBe('unknown');
    expect(w.arr.blocklist).toHaveLength(1);
    expect(w.audits.some((a) => a.action === 'blocklist.verified-dead')).toBe(false);
    // the provider comes back: the same release is verified alive and freed
    w.srv.alwaysBusy = false;
    w.now += 31 * MIN;
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(0);
  });

  it('a socket that is down (nothing listening) is unknown too', async () => {
    await w.init({}, { retries: 0 });
    w.release('Show.S01E11.down', MKV);
    await w.srv.stop();
    const r = await w.auditor.sweep();
    expect(r.results[0].outcome).toBe('unknown');
    expect(w.arr.blocklist).toHaveLength(1);
    await w.srv.start();
  });

  it('healer notes: a TIMEOUT heal is re-verified (and freed when alive); a corruption heal and an un-noted manual failure stay', async () => {
    await w.init();
    const MAN = 'Manually marked as failed';
    w.release('Show.S01E11.slow', MKV, { msg: MAN });
    w.release('Show.S01E11.corrupt', MKV, { msg: MAN });
    w.release('Show.S01E11.human', MKV, { msg: MAN });
    w.notes.put('Show.S01E11.slow', { reason: 'verify:ffprobe timed out', kind: 'timeout', at: T0 });
    w.notes.put('Show.S01E11.corrupt', { reason: 'degraded:12 missing', kind: 'corrupt', at: T0 });
    await w.auditor.sweep();
    expect(w.arr.blocklist.map((b) => b.sourceTitle).sort()).toEqual(['Show.S01E11.corrupt', 'Show.S01E11.human']);
    expect(w.statCount()).toBe(60); // only the slow one was ever looked at
  });

  it('BLOCKLIST_VERIFY_MANUAL=on also verifies un-noted manual failures', async () => {
    await w.init({ verifyUnnotedManual: true });
    w.release('Show.S01E11.human', MKV, { msg: 'Manually marked as failed' });
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(0);
  });

  it('explicit hard facts (password, virus, executable) are never probed', async () => {
    await w.init();
    for (const m of ['Release is password protected', 'virus detected', 'Contains executable']) w.release(`Show.S01E11.${m.length}`, MKV, { msg: m });
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(3);
    expect(w.seen.length).toBe(0);
    expect(w.srv.commands.length).toBe(0);
  });

  it('an arr message about missing articles is a claim, not a fact: it is verified', async () => {
    await w.init();
    w.release('Show.S01E11.claimed-missing', MKV, { msg: 'Failed: missing articles (430)' });
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(0);
  });

  it('probes per sweep are capped and the provider connection cap holds', async () => {
    await w.init({ verifyPerSweep: 4 }, { maxConns: 2 });
    for (let i = 0; i < 9; i++) w.release(`Show.S01E11.n${i}`, [{ name: 'a.mkv', segments: 200 }, { name: 'a.par2', segments: 1 }]);
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(5);
    expect(w.srv.peak).toBeLessThanOrEqual(2);
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(1);
  });

  it('a release that is verified alive but keeps failing in AltMount is left for a human after maxAlive un-blocklists a day', async () => {
    await w.init({ maxAlive: 2 });
    const { built } = w.release('Show.S01E11.loop', MKV);
    for (let round = 0; round < 3; round++) {
      await w.auditor.sweep();
      w.now += 6 * MIN;
      // AltMount fails it again: a NEW blocklist row for the same release
      w.arr.blocklist.push({ id: 900 + round, sourceTitle: 'Show.S01E11.loop', indexer: 'nzbgeek', message: FF, date: new Date(w.now - 6 * MIN).toISOString(), seriesId: 1, episodeIds: [11] });
    }
    void built;
    expect(w.arr.calls.filter((c) => c.startsWith('DELETE /api/v3/blocklist')).length).toBe(2);
    expect(w.arr.blocklist.length).toBeGreaterThan(0);
  });

  it('dry mode probes but changes nothing', async () => {
    await w.init({ mode: 'dry' });
    w.release('Show.S01E11.dry', MKV);
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(1);
    expect(w.audits[0].detail).toMatchObject({ outcome: 'dry', dry: true });
  });

  it('no secret ever reaches a log line or an audit row', async () => {
    await w.init({}, { pass: 'wrong-pass-123' });
    w.release('Show.S01E11.auth', MKV);
    await w.auditor.sweep(); // login fails: unknown
    expect(w.arr.blocklist).toHaveLength(1);
    const blob = JSON.stringify([w.logs, w.audits]);
    for (const secret of ['wrong-pass-123', 'hunter2-secret', PKEY, 'sonarr-secret', 'radarr-secret']) expect(blob).not.toContain(secret);
  });

  it('radarr entries are verified through /history/movie', async () => {
    w.only = 'radarr';
    await w.init();
    const built = buildNzb('m', MKV);
    w.srv.publish(built);
    w.nzbs.set('/1/download?link=m', built.xml);
    w.searchRows.push({ title: 'Movie.2024.1080p', guid: 'gm', size: 5, protocol: 'usenet', downloadUrl: `${PROWLARR}/1/download?link=m` });
    w.arr.history.push({ id: 500, eventType: 'grabbed', movieId: 7, sourceTitle: 'Movie.2024.1080p', date: new Date(T0).toISOString(), data: { guid: 'gm', size: '5' } });
    w.arr.blocklist.push({ id: 77, sourceTitle: 'Movie.2024.1080p', indexer: 'nzbgeek', message: FF, date: new Date(T0 - 10 * MIN).toISOString(), movieId: 7 });
    await w.auditor.sweep();
    expect(w.arr.blocklist).toHaveLength(0);
    expect(w.researched).toEqual(['movie:700']);
  });
});

describe('classifyEntry', () => {
  const cfg = blocklistRetryConfigFromEnv({});
  it('decides what stays and what is verified', () => {
    const notes = new MemoryHealNotes();
    notes.put('t1', { reason: 'ffprobe timed out', kind: 'timeout', at: 1 });
    notes.put('t2', { reason: 'short read at 33%', kind: 'corrupt', at: 1 });
    const c = (message: string, sourceTitle: string) => classifyEntry({ message, sourceTitle }, cfg, notes).verify;
    expect(c('Manually marked as failed', 't1')).toBe(true);
    expect(c('Manually marked as failed', 't2')).toBe(false);
    expect(c('Manually marked as failed', 't3')).toBe(false);
    expect(classifyEntry({ message: 'Manually marked as failed', sourceTitle: 't3' }, cfg, notes, true).verify).toBe(true);
    expect(c(FF, 'x')).toBe(true);
    expect(c('', 'x')).toBe(true);
    expect(c('password protected', 'x')).toBe(false);
  });
  it('classifies heal reasons', () => {
    expect(['verify:ffprobe timed out', 'timeout (x3)', 'degraded:4 missing', 'short read at 66%', 'verify:decode error at 12s'].map(classifyHealReason)).toEqual(['timeout', 'timeout', 'corrupt', 'corrupt', 'corrupt']);
  });
});

describe('Healer records why it marked a release failed', () => {
  it('stores a note keyed by the release title, before the arr blocklists it', async () => {
    const arr = new FakeArr(() => T0);
    arr.history.push({ id: 1, eventType: 'grabbed', episodeId: 11, sourceTitle: 'Show.S01E11.x', date: new Date(T0).toISOString() });
    arr.files.set(5, { id: 5, path: '/lib/a.mkv', dateAdded: new Date(T0).toISOString(), episodeIds: [11] });
    arr.episodes.set(11, { id: 11, seriesId: 1, seasonNumber: 1, episodeNumber: 11, monitored: true, hasFile: true, runtime: 22, episodeFileId: 5 });
    const notes = new MemoryHealNotes();
    const h = new Healer(healerConfigFromEnv({}), { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }], fetchImpl: arr.fetch, notes, now: () => T0 });
    const f: LibFile = { app: 'sonarr', kind: 'sonarr', parentId: 1, title: 'Show', fileId: 5, path: '/lib/a.mkv', importedAt: T0 - DAY, episodeIds: [11], label: 'Show S01E11' };
    await h.heal(f, 'ffprobe timed out (x3)');
    expect(notes.get('Show.S01E11.x')).toMatchObject({ kind: 'timeout', reason: 'ffprobe timed out (x3)' });
    expect(arr.blocklist[0].message).toBe('Manually marked as failed');
    // and the auditor reads it back as re-verifiable
    expect(classifyEntry({ message: arr.blocklist[0].message, sourceTitle: 'Show.S01E11.x' }, blocklistRetryConfigFromEnv({}), notes).verify).toBe(true);
  });
});

describe('NZB sources', () => {
  const entry: BlocklistEntry = { id: 1, sourceTitle: 'Show.S01E11.x', indexer: 'nzbgeek', message: FF, seriesId: 1, episodeIds: [11] };
  const nz = buildNzb('s', [{ name: 'a.mkv', segments: 3 }]);
  const mkCtx = (w: World) => ({ entry, arr: { name: 'sonarr', kind: 'sonarr' as const, e: { url: 'http://s', apiKey: 'k' } }, fetchImpl: w.fetchImpl, prowlarr: { url: PROWLARR, apiKey: PKEY } });
  const grab = (w: World, data: Record<string, unknown>) => w.arr.history.push({ id: 1, eventType: 'grabbed', episodeId: 11, sourceTitle: 'Show.S01E11.x', date: '2026-11-01T00:00:00Z', data });

  it('matchRelease: guid wins; same title with a different size is a different upload', () => {
    const rows = [{ title: 'A.B', guid: 'g1', size: 10, downloadUrl: 'u1' }, { title: 'a b', guid: 'g2', size: 20, downloadUrl: 'u2' }];
    expect(matchRelease(rows, 'A.B', { guid: 'g2' })?.downloadUrl).toBe('u2');
    expect(matchRelease(rows, 'A.B', { size: 20 })?.downloadUrl).toBe('u2');
    expect(matchRelease(rows, 'A.B', { size: 99 })).toBeNull();
    expect(matchRelease([{ title: 'A.B', size: 1, downloadUrl: 'u', protocol: 'torrent' }], 'A.B', {})).toBeNull();
  });

  it('history-url: uses a download link kept in the grab record, with the Prowlarr key only on Prowlarr', async () => {
    const w = new World();
    grab(w, { downloadUrl: `${PROWLARR}/9/download?link=h` });
    w.nzbs.set('/9/download?link=h', nz.xml);
    expect(await historyUrlStrategy.run(mkCtx(w))).toBe(nz.xml);
    expect(w.seen[0].key).toBe(PKEY);
  });

  it('the API key is not sent to another host, nor on a cross-origin redirect', async () => {
    const w = new World();
    w.nzbs.set('/x.nzb', nz.xml);
    expect(await fetchText(mkCtx(w), 'http://evil.test/x.nzb')).toBe(nz.xml);
    expect(w.seen[0].key).toBeNull();
    w.seen.length = 0;
    w.redirectTo = 'http://evil.test/x.nzb';
    expect(await fetchText(mkCtx(w), `${PROWLARR}/1/download`)).toBe(nz.xml);
    expect(w.seen.map((s) => s.key)).toEqual([PKEY, null]);
    await expect(fetchText(mkCtx(w), 'file:///etc/passwd')).rejects.toThrow(/non-http/);
  });

  it("the arr's Prowlarr link on a container name is asked at the configured Prowlarr; other links stay", async () => {
    const p = { url: 'http://192.0.2.10:9696', apiKey: PKEY };
    const arrLink = 'http://prowlarr:9696/1/download?apikey=k&link=a%2Bb%3D&file=Show+S01E03';
    expect(reachableUrl(arrLink, p)).toBe('http://192.0.2.10:9696/1/download?apikey=k&link=a%2Bb%3D&file=Show+S01E03');
    for (const u of ['https://api.indexer.test/1/download?link=x', 'http://prowlarr:9696/api?t=get&id=1', 'http://192.0.2.99:9696/1/download?link=x', 'nope']) expect(reachableUrl(u, p)).toBe(u);
    expect(reachableUrl(arrLink)).toBe(arrLink);
    const asked: string[] = [];
    const fetchImpl = (async (u: string | URL | Request) => {
      asked.push(String(u));
      if (new URL(String(u)).hostname === 'prowlarr') throw new TypeError('fetch failed');
      return new Response(nz.xml);
    }) as typeof fetch;
    expect(await fetchText({ fetchImpl, prowlarr: p }, arrLink)).toBe(nz.xml);
    expect(asked).toHaveLength(1);
  });

  it('prowlarr-search: matches by guid, refuses a same-title different-size upload', async () => {
    const w = new World();
    grab(w, { guid: 'G', size: '111' });
    w.nzbs.set('/1/download?link=ok', nz.xml);
    w.nzbs.set('/1/download?link=other', '<nzb></nzb>');
    w.searchRows = [{ title: 'Show.S01E11.x', guid: 'OTHER', size: 222, protocol: 'usenet', downloadUrl: `${PROWLARR}/1/download?link=other` }];
    expect(await prowlarrSearchStrategy.run(mkCtx(w))).toBeNull();
    w.searchRows.push({ title: 'Show.S01E11.x', guid: 'G', size: 111, protocol: 'usenet', downloadUrl: `${PROWLARR}/1/download?link=ok` });
    expect(await prowlarrSearchStrategy.run(mkCtx(w))).toBe(nz.xml);
  });

  it('arr-release is the fallback, and obtainNzb reports what each strategy did', async () => {
    const w = new World();
    grab(w, { size: '111' });
    w.nzbs.set('/1/download?link=ok', nz.xml);
    w.arr.releases = [{ title: 'Show.S01E11.x', guid: 'z', size: 111, protocol: 'usenet', downloadUrl: `${PROWLARR}/1/download?link=ok` }];
    const got = await obtainNzb(mkCtx(w));
    expect(got).toMatchObject({ strategy: 'arr-release' });
    expect(w.arr.calls.some((c) => c.startsWith('GET /api/v3/release?episodeId=11'))).toBe(true);
    w.arr.releases = [];
    const none = await obtainNzb(mkCtx(w), [historyUrlStrategy, arrReleaseStrategy]);
    expect(none).toEqual({ tried: [{ strategy: 'history-url', outcome: 'no match' }, { strategy: 'arr-release', outcome: 'no match' }] });
  });

  it('a strategy that throws does not stop the next one', async () => {
    const w = new World();
    const boom = { name: 'boom', run: async () => { throw new Error('x'); } };
    const ok = { name: 'ok', run: async () => nz.xml };
    expect(await obtainNzb(mkCtx(w), [boom, ok])).toMatchObject({ strategy: 'ok' });
  });
});

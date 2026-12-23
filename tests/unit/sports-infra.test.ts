import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskCache, politeFetch, RateLimiter, UpstreamError, USER_AGENT } from '../../server/src/sports/sports-infra';
import { HealthBook, HIDDEN_RETRY_MS, SOURCES, isEnabled, probeSource, type SourceDef } from '../../server/src/sports/source-health';

describe('request budget', () => {
  it('lets a burst of 2 through and spaces the rest at 2 req/s', async () => {
    let t = 0;
    const slept: number[] = [];
    const lim = new RateLimiter(2, 6, () => t, async (ms) => { slept.push(ms); t += ms; });
    for (let i = 0; i < 6; i++) (await lim.acquire())();
    expect(slept.length).toBe(4);
    expect(t).toBeGreaterThanOrEqual(1900);
    expect(t).toBeLessThanOrEqual(2100); // 6 requests: 2 in the burst, 4 more at 500 ms each
  });
  it('a league page (25 requests) goes out at once after a quiet spell; the average stays at 2 a second', async () => {
    let t = 0;
    const lim = new RateLimiter(2, 8, () => t, async (ms) => { t += ms; }, 30);
    for (let i = 0; i < 25; i++) (await lim.acquire())();
    expect(t).toBe(0);
    for (let i = 0; i < 25; i++) (await lim.acquire())();
    expect(t).toBeGreaterThanOrEqual(9900); // the burst is spent: 20 more at 500 ms each
  });
  it('caps concurrency', async () => {
    const lim = new RateLimiter(1000, 2);
    const a = await lim.acquire(), b = await lim.acquire();
    let third = false;
    void lim.acquire().then(() => { third = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(third).toBe(false);
    a();
    await new Promise((r) => setTimeout(r, 10));
    expect(third).toBe(true);
    b();
  });
  it('politeFetch sends the descriptive User-Agent and turns a 429 into UpstreamError', async () => {
    let seen: Record<string, string> = {};
    const f = (async (_u: string, init: { headers: Record<string, string> }) => { seen = init.headers; return { ok: false, status: 429, headers: new Headers({ 'retry-after': '30' }) } as Response; }) as unknown as typeof fetch;
    await expect(politeFetch(f)('https://example.org/x')).rejects.toMatchObject({ status: 429, rateLimited: true, retryAfterSec: 30 });
    expect(seen['user-agent']).toBe(USER_AGENT);
    expect(USER_AGENT).toBe('evsiu-media/1.0 (household sports app)');
  });
});

describe('disk cache', () => {
  it('serves fresh, reloads when stale, falls back to the stale copy when the reload fails, and stays under its cap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-dc-'));
    let now = 1000;
    const c = new DiskCache(dir, 2000, () => now);
    expect((await c.get('k', 100, async () => 1)).value).toBe(1);
    now += 50;
    expect((await c.get('k', 100, async () => 2)).value).toBe(1);
    now += 100;
    expect((await c.get('k', 100, async () => 3)).value).toBe(3);
    now += 1000;
    const r = await c.get('k', 100, async () => { throw new Error('down'); });
    expect(r).toMatchObject({ value: 3, stale: true });
    await expect(c.get('other', 100, async () => { throw new Error('down'); })).rejects.toThrow('down');
    for (let i = 0; i < 30; i++) c.write(`big${i}`, Array.from({ length: 300 }, () => Math.random()).join(','));
    expect(readdirSync(dir).length).toBeLessThan(30);
  });
  it('stays under its cap through many writes, and rewriting one key never pushes the others out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-'));
    const c = new DiskCache(dir, 20_000);
    const big = () => Array.from({ length: 100 }, () => Math.random()).join(',');
    c.write('kept', 1);
    for (let i = 0; i < 100; i++) c.write('same', big());
    expect(c.read('kept')?.v).toBe(1);
    for (let i = 0; i < 100; i++) {
      c.write(`k${i}`, big());
      expect(readdirSync(dir).reduce((n, f) => n + statSync(join(dir, f)).size, 0)).toBeLessThanOrEqual(20_000);
    }
    expect(c.read('k99')).toBeDefined();
  });
});

describe('source health state machine', () => {
  const log: string[] = [];
  const mk = () => { let t = 0; const b = new HealthBook(() => t, (e) => log.push(`${e.source}:${e.from}>${e.to}`)); return { b, tick: (ms: number) => { t += ms; } }; };
  it('1 failure stays ok, 2 -> stale, 3 -> hidden; recovery goes hidden -> stale -> ok', () => {
    const { b } = mk();
    b.failure('mlb', new Error('x')); expect(b.state('mlb')).toBe('ok');
    b.failure('mlb', new Error('x')); expect(b.state('mlb')).toBe('stale');
    b.failure('mlb', new Error('x')); expect(b.state('mlb')).toBe('hidden');
    expect(b.visible('mlb')).toBe(false);
    b.success('mlb'); expect(b.state('mlb')).toBe('stale'); expect(b.visible('mlb')).toBe(true);
    b.success('mlb'); expect(b.state('mlb')).toBe('ok');
    expect(log).toEqual(expect.arrayContaining(['mlb:ok>stale', 'mlb:stale>hidden', 'mlb:hidden>stale', 'mlb:stale>ok']));
  });
  it('a hidden source gets one trial fetch every 15 min, and a good answer brings it back without the nightly canary', () => {
    const { b, tick } = mk();
    tick(3600_000);
    for (let i = 0; i < 3; i++) b.failure('espn', new UpstreamError(403, 'site.api.espn.com'));
    expect(b.state('espn')).toBe('hidden');
    expect(b.mayFetch('espn')).toBe(false);
    tick(HIDDEN_RETRY_MS);
    expect(b.mayFetch('espn')).toBe(true); // the trial
    expect(b.mayFetch('espn')).toBe(false); // only one caller takes it
    b.failure('espn', new UpstreamError(403, 'site.api.espn.com'));
    tick(HIDDEN_RETRY_MS - 1);
    expect(b.mayFetch('espn')).toBe(false);
    tick(1);
    expect(b.mayFetch('espn')).toBe(true);
    b.success('espn');
    expect(b.state('espn')).toBe('stale');
    expect(b.mayFetch('espn')).toBe(true);
    expect(b.mayFetch('espn', { SRC_ESPN: 'off' })).toBe(false);
  });
  it('a changed shape twice hides the module even without three failures', () => {
    const { b } = mk();
    b.failure('nhl', new Error('shape'), true); b.failure('nhl', new Error('shape'), true);
    expect(b.state('nhl')).toBe('hidden');
  });
  it('429 backs off (15 min, doubling) and never counts towards hidden', () => {
    const { b, tick } = mk();
    for (let i = 0; i < 5; i++) b.failure('openf1', new UpstreamError(429, 'api.openf1.org'));
    expect(b.state('openf1')).toBe('ok');
    expect(b.backedOff('openf1')).toBe(true);
    expect(b.mayFetch('openf1')).toBe(false);
    expect(b.visible('openf1')).toBe(true);
    tick(7 * 3600_000);
    expect(b.backedOff('openf1')).toBe(false);
  });
  it('kill switch: SRC_* = off hides the module and fetches nothing', () => {
    const { b } = mk();
    expect(isEnabled('savant', {})).toBe(true);
    expect(isEnabled('savant', { SRC_SAVANT: 'off' })).toBe(false);
    expect(b.visible('savant', { SRC_SAVANT: 'off' })).toBe(false);
    const rep = b.report({ SRC_SAVANT: 'off' });
    expect(rep.sources.find((s) => s.id === 'savant')).toMatchObject({ state: 'hidden', enabled: false });
    expect(isEnabled('not-a-source', {})).toBe(false);
  });
  it('report carries last success and age', () => {
    const { b, tick } = mk();
    tick(5000); b.success('espn'); tick(61_000);
    expect(b.report().sources.find((s) => s.id === 'espn')).toMatchObject({ state: 'ok', lastOk: 5000, ageSec: 61 });
  });
  it('every registered source has a kill switch, a credit line and a canary; unreachable-from-NAS sources are absent', () => {
    for (const s of SOURCES) { expect(s.killSwitch).toMatch(/^SRC_[A-Z0-9_]+$/); expect(s.credit.length).toBeGreaterThan(5); expect(s.canary.url).toMatch(/^https:\/\//); }
    const hosts = SOURCES.map((s) => new URL(s.canary.url).host).join(' ');
    for (const bad of ['cdn.nba.com', 'stats.nba.com', 'livetiming.formula1.com', 'clubelo', 'tennis-data', 'understat']) expect(hosts).not.toContain(bad);
  });
  const def = (check: SourceDef['canary']['check'], extra: Partial<SourceDef['canary']> = {}): SourceDef => ({ id: 'jolpica', label: 'J', killSwitch: 'SRC_JOLPICA', credit: 'credit', canary: { url: 'https://api.jolpi.ca/x', check, ...extra } });
  const resp = (body: unknown, headers: Record<string, string> = {}) => (async () => ({ ok: true, status: 200, headers: new Headers(headers), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }) as unknown as Response) as unknown as typeof fetch;
  it('a probe records success; a wrong shape counts as a shape failure; a stale Last-Modified fails', async () => {
    const { b } = mk();
    expect(await probeSource(def((x) => !!(x as { ok?: boolean }).ok), b, resp({ ok: true }))).toBe(true);
    expect(await probeSource(def((x) => !!(x as { ok?: boolean }).ok), b, resp({ renamed: true }))).toBe(false);
    expect(await probeSource(def((x) => !!(x as { ok?: boolean }).ok), b, resp({ renamed: true }))).toBe(false);
    expect(b.state('jolpica')).toBe('hidden');
    const old = new Date(Date.now() - 30 * 86_400_000).toUTCString();
    const { b: b2 } = mk();
    expect(await probeSource(def(() => true, { method: 'HEAD', lastModified: true, maxAgeDays: 3 }), b2, resp('', { 'last-modified': old }))).toBe(false);
    expect(await probeSource(def(() => true, { method: 'HEAD', lastModified: true, maxAgeDays: 3 }), b2, resp('', { 'last-modified': new Date().toUTCString() }))).toBe(true);
  });
});

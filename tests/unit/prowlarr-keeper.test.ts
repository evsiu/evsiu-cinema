import { describe, expect, it } from 'vitest';
import { ProwlarrKeeper, neverReached } from '../../server/src/pipeline/prowlarr-keeper';
import { SharedIndexerBudget, budgetConfigFromEnv } from '../../server/src/pipeline/indexer-budget';

const DEAD = 'Unable to connect to indexer, check the log for more details';
const LIMIT = 'Request limit reached: API calls exceeded';

/** a Prowlarr that behaves like the real one: a failed test pauses longer, a passed one ends the pause */
function prowlarr() {
  const s = {
    t: 10_000_000,
    up: true,
    says: { 24: '', 25: '' } as Record<number, string>,
    till: new Map<number, number>(),
    tests: [] as number[],
  };
  const list = [{ id: 24, name: 'NZBgeek', enable: true, protocol: 'usenet' }, { id: 25, name: 'Usenet-Crawler', enable: true, protocol: 'usenet' }, { id: 3, name: 'Old tracker', enable: true, protocol: 'torrent' }, { id: 4, name: 'Off', enable: false, protocol: 'usenet' }];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (!s.up) throw new TypeError('fetch failed');
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const path = new URL(url).pathname;
    if (path === '/api/v1/indexer') return json(list);
    if (path === '/api/v1/indexerstatus') return json([...s.till].map(([indexerId, at]) => ({ indexerId, disabledTill: new Date(at).toISOString() })));
    const { id } = JSON.parse(String(init?.body)) as { id: number };
    s.tests.push(id);
    if (!s.says[id]) return s.till.delete(id), json({});
    s.till.set(id, s.t + 3 * 3600_000);
    return json([{ errorMessage: s.says[id] }], 400);
  }) as unknown as typeof fetch;
  const back: string[][] = [];
  const budget = new SharedIndexerBudget({ config: () => budgetConfigFromEnv({} as NodeJS.ProcessEnv) });
  const k = new ProwlarrKeeper({ endpoint: () => ({ url: 'http://prowlarr:9696/', key: 'k' }), fetchImpl, now: () => s.t, onBack: (n) => void back.push(n), budget });
  const pause = () => [24, 25].forEach((id) => s.till.set(id, s.t + 3 * 3600_000));
  /** minute by minute */
  const run = async (min: number) => {
    for (let i = 0; i < min; i++) (await k.tick(), (s.t += 60_000));
  };
  return { s, k, back, pause, run };
}

describe('Prowlarr keeper', () => {
  it('asks no indexer anything while none is paused', async () => {
    const p = prowlarr();
    await p.run(30);
    expect(p.s.tests).toEqual([]);
    expect(p.k.down()).toBeUndefined();
  });

  it('26 Dec: the line is down half an hour, Prowlarr pauses for three; search is back within 5 minutes of the line', async () => {
    const p = prowlarr();
    p.s.says = { 24: DEAD, 25: DEAD };
    p.pause();
    await p.run(30);
    expect(p.k.down()).toEqual({ since: 10_000_000 });
    expect(p.back).toEqual([]);
    expect(p.s.tests.length).toBeLessThan(20);
    p.s.says = { 24: '', 25: '' };
    await p.run(5);
    expect(p.s.till.size).toBe(0);
    expect(p.k.down()).toBeUndefined();
    expect(p.back).toEqual([['NZBgeek', 'Usenet-Crawler']]);
  });

  it('a daily limit is asked about once, then left to Prowlarr until its pause is over', async () => {
    const p = prowlarr();
    p.s.says = { 24: LIMIT, 25: '' };
    p.s.till.set(24, p.s.t + 3600_000);
    await p.run(120);
    expect(p.s.tests).toEqual([24]);
    // one indexer still searches: search is not down
    expect(p.k.down()).toBeUndefined();
  });

  it('an indexer that stays out while another works is tried less and less often', async () => {
    const p = prowlarr();
    p.s.says = { 24: '', 25: DEAD };
    p.s.till.set(25, p.s.t + 3600_000);
    await p.run(240);
    expect(p.s.tests.length).toBeLessThan(14);
  });

  it('a pause that ran out by itself still wakes Sonarr and Radarr', async () => {
    const p = prowlarr();
    p.s.says = { 24: LIMIT, 25: LIMIT };
    p.pause();
    await p.run(1);
    expect(p.k.down()).toBeTruthy();
    p.s.till.clear();
    await p.run(1);
    expect(p.back).toEqual([[]]);
  });

  it('Prowlarr itself away: one missed answer is a restart, two are down', async () => {
    const p = prowlarr();
    p.s.up = false;
    await p.run(1);
    expect(p.k.down()).toBeUndefined();
    await p.run(1);
    expect(p.k.down()).toBeTruthy();
    p.s.up = true;
    await p.run(1);
    expect(p.k.down()).toBeUndefined();
    expect(p.back).toHaveLength(1);
  });

  it('tells a dead line from a refusal; unknown words are a refusal', () => {
    for (const w of [DEAD, "The proxy tunnel request to proxy 'http://gluetun:8888/' failed with status code '503'", 'timed out', 'Name or service not known (indexer:443)', 'Unable to connect to indexer, connection failure. Check your connection to the indexer’s server and DNS.', 'HTTP request failed: [503:ServiceUnavailable]']) expect(neverReached(w), w).toBe(true);
    for (const w of [LIMIT, 'Invalid API Key', 'HTTP request failed: [429:TooManyRequests] unable to connect', 'Your account has expired', 'Something else']) expect(neverReached(w), w).toBe(false);
  });
});

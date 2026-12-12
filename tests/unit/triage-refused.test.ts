// An indexer that refuses NZB downloads (its daily download cap: Usenet-Crawler answering HTTP 429 to every getnzb, 12 Dec 2026) must never
// supply the unchecked fallback: the arr's own grab of that copy fails the same way and leaves no failed-download event to move on from
// (Weathering with You: 3 minutes on a copy Radarr could not fetch).
import { describe, expect, it } from 'vitest';
import { ReleaseTriage, indexerKeys, isDownloadRefusal, sampleNzb, triageConfigFromEnv, type TriageCandidate } from '../../server/src/pipeline/release-triage';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import type { ArticleSource } from '../../server/src/usenet/nntp';
import { buildNzb } from './nntp-fakes';
import { parseNzb } from '../../server/src/usenet/nzb';

const GOOD = buildNzb('good', [{ name: 'Weathering.with.You.2019.2160p.mkv', segments: 200 }]);

function world() {
  let now = Date.parse('2026-12-12T04:33:00Z');
  const fetched: string[] = [];
  const fetchImpl = (async (url: string | URL) => {
    const u = String(url);
    fetched.push(u);
    if (u.includes('usenet-crawler')) return new Response('<title>Too Many Requests</title>', { status: 429 });
    return new Response(GOOD.xml, { status: 200 });
  }) as unknown as typeof fetch;
  const src: ArticleSource = { statMany: async (ids) => ids.map((id) => ({ id, state: 'present' as const })), body: async () => ({ state: 'present' as const }) };
  const audits: string[] = [];
  const tri = new ReleaseTriage({ ...triageConfigFromEnv({}), slowMs: 0 }, {
    src, fetchImpl, now: () => now, rand: () => 0.5,
    budget: new SharedIndexerBudget({ now: () => now }),
    audit: { add: (e: { action: string }) => void audits.push(e.action) } as never,
  });
  return { tri, fetched, audits, advance: (ms: number) => { now += ms; } };
}

const uc = (i: number, rank: number): TriageCandidate => ({ sig: `uc${i}`, guid: `uc${i}`, indexerId: 2, indexer: 'Usenet-Crawler (Prowlarr)', title: `Weathering.With.You.2019.2160p.UC${i}`, rank, downloadUrl: `https://www.usenet-crawler.com/getnzb/${i}.nzb&i=1&r=KEY` });
const geek = (i: number, rank: number): TriageCandidate => ({ sig: `ng${i}`, guid: `ng${i}`, indexerId: 1, indexer: 'NZBgeek', title: `Weathering.with.You.2019.2160p.NG${i}`, rank, downloadUrl: `http://prowlarr:9696/24/download?link=x${i}&apikey=KEY` });

describe('indexer that refuses NZB downloads', () => {
  it('recognises a refusal and keys an indexer by name and by link (the "(Prowlarr)" suffix and the key never matter)', () => {
    expect(isDownloadRefusal('HTTP 429')).toBe(true);
    expect(isDownloadRefusal('HTTP 403')).toBe(true);
    expect(isDownloadRefusal('HTTP 404')).toBe(false);
    expect(isDownloadRefusal('fetch failed')).toBe(false);
    expect(indexerKeys(uc(1, 0))).toEqual(['n:usenet-crawler', 'u:www.usenet-crawler.com']);
    expect(indexerKeys(geek(1, 0))).toEqual(['n:nzbgeek', 'u:prowlarr:9696/24']);
    expect(indexerKeys({ indexer: 'Usenet-Crawler' })).toEqual(['n:usenet-crawler']);
  });

  it('Weathering with You: only refused copies -> no pick, no fallback (nothing to grab), and the indexer is parked', async () => {
    const w = world();
    const sel = await w.tri.select([uc(1, 0), uc(2, 1), uc(3, 2)], { itemKey: 'Weathering with You' });
    expect(sel.pick).toBeUndefined();
    expect(sel.fallback).toBeUndefined();
    expect(sel.allDead).toBe(false);
    expect([...sel.results.values()].every((r) => r.verdict === 'unknown' && r.refused)).toBe(true);
    expect(w.audits.filter((a) => a === 'release.triage.indexer-refuses')).toHaveLength(1);
    expect(w.tri.refuses(uc(9, 0))).toBe(true);
    expect(w.tri.refuses({ indexer: 'Usenet-Crawler' })).toBe(true);
    expect(w.tri.refuses(geek(1, 0))).toBe(false);
  });

  it('while parked its copies are not fetched again; a healthy copy elsewhere wins; after the park it is tried again', async () => {
    const w = world();
    await w.tri.select([uc(1, 0)], {});
    const before = w.fetched.filter((u) => u.includes('usenet-crawler')).length;
    const sel = await w.tri.select([uc(2, 0), geek(1, 1)], {});
    expect(w.fetched.filter((u) => u.includes('usenet-crawler')).length).toBe(before);
    expect(sel.pick?.sig).toBe('ng1');
    w.advance(31 * 60_000);
    expect(w.tri.refuses(uc(3, 0))).toBe(false);
    await w.tri.select([uc(3, 0)], {});
    expect(w.fetched.filter((u) => u.includes('usenet-crawler')).length).toBe(before + 1);
  });

  it('an unknown that is NOT a refusal (provider trouble, a timeout) is still the fallback, as before', async () => {
    const tri = new ReleaseTriage({ ...triageConfigFromEnv({}), slowMs: 0 }, {
      src: { statMany: async (ids) => ids.map((id) => ({ id, state: 'error' as const, detail: 'timeout' })), body: async () => ({ state: 'error' as const }) },
      fetchImpl: (async () => new Response(GOOD.xml)) as unknown as typeof fetch, budget: new SharedIndexerBudget({}), rand: () => 0.5,
    });
    const sel = await tri.select([geek(1, 0), geek(2, 1)], {});
    expect(sel.pick).toBeUndefined();
    expect(sel.fallback?.sig).toBe('ng1');
  });

  it('TRIAGE_REFUSED_PARK_MIN sets the park (default 30 min; 0 = off)', () => {
    expect(triageConfigFromEnv({}).refusedParkMs).toBe(30 * 60_000);
    expect(triageConfigFromEnv({ TRIAGE_REFUSED_PARK_MIN: '0' }).refusedParkMs).toBe(0);
  });
});

describe('a RAR set renamed with mixed volume widths (12 Dec 2026: A Silent Voice failed in AltMount; every Shoplifters copy is numbered so)', () => {
  const vol = (n: string) => ({ name: `Koe.no.katachi.2016.1080p.BluRay.DD5.1.x264-VietHD-Obfuscated.part${n}.rar`, segments: 20 });
  const mixed = [...Array.from({ length: 9 }, (_, i) => vol(String(i + 1).padStart(2, '0'))), ...Array.from({ length: 81 }, (_, i) => vol(String(i + 10).padStart(3, '0')))];
  it('part01..part09 next to part010..part090 is flagged, never dead from the listing alone; one width throughout is not flagged', () => {
    const bad = sampleNzb(parseNzb(buildNzb('mx', mixed).xml));
    expect(bad.preVerdict).toBeUndefined();
    expect(bad.archiveSet).toBe(true);
    expect(bad.ids.length).toBeGreaterThan(0);
    expect(bad.scrambledRar).toMatch(/mixed widths/);
    const fine = sampleNzb(parseNzb(buildNzb('ok', Array.from({ length: 90 }, (_, i) => vol(String(i + 1).padStart(2, '0')))).xml));
    expect(fine.scrambledRar).toBeUndefined();
    expect(fine.archiveSet).toBe(true);
    expect(sampleNzb(parseNzb(buildNzb('3w', [vol('1'), vol('02'), vol('003')]).xml)).scrambledRar).toMatch(/mixed widths/);
  });

  it('a complete one is unknown (a last-resort fallback, never counted as taken down); a clean healthy copy wins over it', async () => {
    const MX = buildNzb('mx', mixed);
    const mk = (clean: boolean) => {
      let now = 0;
      const fetchImpl = (async (url: string | URL) => new Response(String(url).includes('mx') ? MX.xml : GOOD.xml, { status: 200 })) as unknown as typeof fetch;
      const src: ArticleSource = { statMany: async (ids) => ids.map((id) => ({ id, state: 'present' as const })), body: async () => ({ state: 'present' as const }) };
      const tri = new ReleaseTriage({ ...triageConfigFromEnv({}), slowMs: 0 }, { src, fetchImpl, now: () => now++, rand: () => 0.5, budget: new SharedIndexerBudget({ now: () => now }) });
      const c = (i: number, rank: number, url: string): TriageCandidate => ({ sig: `c${i}`, guid: `c${i}`, indexerId: 1, indexer: 'NZBgeek', title: `Shoplifters.2018.1080p.C${i}`, rank, downloadUrl: url });
      return { tri, cands: clean ? [c(1, 0, 'http://p/mx1'), c(2, 1, 'http://p/good2')] : [c(1, 0, 'http://p/mx1')] };
    };
    const only = mk(false);
    const s1 = await only.tri.select(only.cands);
    expect(s1.pick).toBeUndefined();
    expect(s1.fallback?.sig).toBe('c1');
    expect(s1.allDead).toBe(false);
    expect(s1.deadCount).toBe(0);
    expect(s1.results.get('c1')?.verdict).toBe('unknown');
    const both = mk(true);
    const s2 = await both.tri.select(both.cands);
    expect(s2.pick?.sig).toBe('c2');
  });
});

describe('verdicts of the old listing-only rule', () => {
  it('a persisted "mixed widths" dead verdict is dropped on load; other dead verdicts stay', async () => {
    const { VerdictCache } = await import('../../server/src/pipeline/release-triage');
    const now = Date.now();
    const removed: string[] = [];
    const store = {
      load: () => [
        { key: 'a', value: JSON.stringify({ verdict: 'dead', reason: 'RAR volumes numbered with mixed widths (part00 + part000): the set cannot be chained in order', at: now }), at: now },
        { key: 'b', value: JSON.stringify({ verdict: 'dead', reason: '4/24 sampled articles of the main video are missing', at: now }), at: now },
      ],
      save: () => undefined,
      remove: (k: string) => void removed.push(k),
    };
    const c = new VerdictCache(triageConfigFromEnv({}), store, () => now);
    expect(c.get('a')).toBeUndefined();
    expect(c.get('b')?.verdict).toBe('dead');
    expect(removed).toEqual(['a']);
  });
});

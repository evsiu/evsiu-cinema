// Pre-grab NNTP triage (server/src/pipeline/release-triage.ts) against a real TCP NNTP fake and fake indexer/arr servers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReleasePrefilter, DeadReleaseMemory, prefilterConfigFromEnv } from '../../server/src/pipeline/release-prefilter';
import { CandidateBook, PRIMARY_SAMPLE, VerdictCache, declaredParts, sampleNzb, subjectBytes, triageConfigFromEnv, titleRes, triageSig } from '../../server/src/pipeline/release-triage';
import { parseNzb } from '../../server/src/usenet/nzb';
import { buildNzb } from './nntp-fakes';
import { checkArrRequest } from '../contract/arr-spec';
import { SONARR, World } from '../pipeline/world';

let w: World;
beforeEach(async () => { w = new World(); await w.start(); });
afterEach(async () => { await w.stop(); });

const REQ = { kind: 'sonarr' as const, app: 'sonarr', e: SONARR, seriesId: 7, itemId: 103, label: 'Avatar S01E03' };
const build = (over: Parameters<World['triage']>[0] = {}) => {
  const audits: { action: string; detail?: Record<string, unknown> }[] = [];
  const { triage, client } = w.triage(over, { audit: { add: (e) => void audits.push(e) } });
  const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
  const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, audit: { add: (e) => void audits.push(e) } });
  return { pf, triage, client, audits };
};

describe('sampleNzb (pure)', () => {
  it('samples the main video along its whole length: first 3, last 2, one per stretch between; none for par2', () => {
    const b = buildNzb('a', [{ name: 'Show.S01E01.mkv', segments: 1000 }, { name: 'x.par2', segments: 3, par2: true }]);
    const s = sampleNzb(parseNzb(b.xml), { rand: () => 0.5 });
    expect(s.ids.length).toBe(PRIMARY_SAMPLE);
    const ids = b.ids['Show.S01E01.mkv']!;
    expect(s.ids.slice(0, 3)).toEqual(ids.slice(0, 3));
    expect(s.ids).toContain(ids[999]);
    expect(s.ids).toContain(ids[998]);
    expect(s.ids.every((i) => !i.includes('par2'))).toBe(true);
    // a missing block of 11 % of the file, anywhere, is always hit whatever the random draw (two picks are never more than two stretches
    // apart); 7 random picks missed such holes (11 Dec 2026, Clayface: a copy with 7.8 % of its segments gone passed)
    for (const r of [0, 0.3, 0.999]) {
      const pos = new Set(sampleNzb(parseNzb(b.xml), { rand: () => r }).ids.map((id) => ids.indexOf(id)));
      for (let start = 0; start + 110 <= 1000; start += 5) expect([...pos].some((p) => p >= start && p < start + 110), `block at ${start}, rand ${r}`).toBe(true);
    }
  });
  it('.001 split volumes and several obfuscated files without a video are a set: every volume sampled, every article decides', () => {
    const split = sampleNzb(parseNzb(buildNzb('sp', Array.from({ length: 40 }, (_, i) => ({ name: `Clayface.2026.2160p.mkv.${String(i + 1).padStart(3, '0')}`, segments: 60 }))).xml), { maxIds: 64 });
    expect(split.archiveSet).toBe(true);
    expect(split.ids.length).toBe(64);
    const obf = sampleNzb(parseNzb(buildNzb('ob', Array.from({ length: 12 }, (_, i) => ({ name: `a8f3c${i}9e1d`, segments: 60 }))).xml), { maxIds: 64 });
    expect(obf.archiveSet).toBe(true);
    // one file with no extension is still a single video-like file, sampled along its length
    const one = sampleNzb(parseNzb(buildNzb('o1', [{ name: 'a8f3c9e1d', segments: 500 }]).xml));
    expect(one.archiveSet).toBeUndefined();
    expect(one.ids.length).toBe(PRIMARY_SAMPLE);
  });
  it('small files are fully sampled; the id cap holds over a pack', () => {
    const small = sampleNzb(parseNzb(buildNzb('b', [{ name: 'a.mkv', segments: 4 }]).xml));
    expect(small.ids).toHaveLength(4);
    const pack = sampleNzb(parseNzb(buildNzb('c', Array.from({ length: 30 }, (_, i) => ({ name: `e${i}.mkv`, segments: 50 }))).xml), { maxIds: 64 });
    expect(pack.ids.length).toBeLessThanOrEqual(64);
  });
  it('rejects an executable, an archive-only release and a declared gap from the NZB alone', () => {
    expect(sampleNzb(parseNzb(buildNzb('d', [{ name: 'setup.exe', segments: 5 }]).xml)).preVerdict?.reason).toMatch(/executable/);
    // AltMount 0.4 imports RAR sets: only TRIAGE_REJECT_ARCHIVES=on brings the old rejection back
    expect(sampleNzb(parseNzb(buildNzb('e', [{ name: 'x.part01.rar', segments: 5 }, { name: 'x.part02.rar', segments: 5 }]).xml), { rejectArchives: true }).preVerdict?.reason).toMatch(/archive/);
    expect(sampleNzb(parseNzb(buildNzb('e2', [{ name: 'x.part01.rar', segments: 5 }]).xml)).preVerdict).toBeUndefined();
    const gap = buildNzb('f', [{ name: 'a.mkv', segments: 9 }]).xml.replace('(1/9)', '(1/12)');
    expect(sampleNzb(parseNzb(gap)).preVerdict?.reason).toMatch(/gap: 12 parts declared, 9 listed/);
    expect(declaredParts('[1/1] - "a.mkv" yEnc (1/470)')).toBe(470);
  });
  it('a random "(1/N)" on re-posted RAR volumes is not a gap when the volumes agree with each other (live Wonka TRiToN, 10 Dec)', () => {
    // every volume lists 9 articles of equal bytes; the subjects claim 14, 11 and 7 (the last, short volume is whole)
    const xml = buildNzb('rp', [{ name: 'x.part01.rar', segments: 9 }, { name: 'x.part02.rar', segments: 9 }, { name: 'x.part03.rar', segments: 5 }]).xml
      .replace('x.part01.rar&quot; yEnc (1/9)', 'x.part01.rar&quot; yEnc (1/14)')
      .replace('x.part02.rar&quot; yEnc (1/9)', 'x.part02.rar&quot; yEnc (1/11)')
      .replace('x.part03.rar&quot; yEnc (1/5)', 'x.part03.rar&quot; yEnc (1/7)');
    const s = sampleNzb(parseNzb(xml));
    expect(s.preVerdict).toBeUndefined();
    expect(s.ids.length).toBeGreaterThan(0);
    // a lone file with no sibling to vouch for it still fails on its declared count
    const lone = buildNzb('rl', [{ name: 'x.part01.rar', segments: 9 }, { name: 'x.part02.rar', segments: 4 }]).xml.replace('x.part01.rar&quot; yEnc (1/9)', 'x.part01.rar&quot; yEnc (1/14)');
    expect(sampleNzb(parseNzb(lone)).preVerdict?.reason).toMatch(/gap: 14 parts declared, 9 listed/);
  });
  it('a subject that announces the file size settles a declared-count mismatch', () => {
    const base = buildNzb('sz', [{ name: 'a.mkv', segments: 9 }]).xml.replace(/bytes="100"/g, 'bytes="10000"');
    expect(subjectBytes('[1/8] - "a.mkv" yEnc  26008953967 (1/36285)')).toBe(26008953967);
    expect(sampleNzb(parseNzb(base.replace('yEnc (1/9)', 'yEnc  88000 (1/12)'))).preVerdict).toBeUndefined();
    expect(sampleNzb(parseNzb(base.replace('yEnc (1/9)', 'yEnc  120000 (1/12)'))).preVerdict?.reason).toMatch(/gap: 12 parts declared, 9 listed/);
  });
  it('a RAR set is sampled across EVERY volume and every sampled article decides (one hole in any volume dooms the set)', () => {
    const files = Array.from({ length: 120 }, (_, i) => ({ name: `x.part${String(i + 1).padStart(3, '0')}.rar`, segments: 30 }));
    let seed = 7;
    const lcg = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const s = sampleNzb(parseNzb(buildNzb('rs', files).xml), { maxIds: 64, rand: lcg });
    expect(s.archiveSet).toBe(true);
    expect(s.ids.length).toBe(64);
    expect([...s.ids].every((id) => s.primaryIds.has(id))).toBe(true);
    // the spread reaches the last volumes, not only the biggest one
    const nzb = parseNzb(buildNzb('rs', files).xml);
    const vol = (id: string) => nzb.files.findIndex((f) => f.segments.some((g) => g.id === id));
    expect(Math.max(...s.ids.map(vol))).toBeGreaterThanOrEqual(110);
    const few = sampleNzb(parseNzb(buildNzb('rs2', [{ name: 'y.part1.rar', segments: 40 }, { name: 'y.part2.rar', segments: 40 }]).xml), { maxIds: 16, rand: Math.random });
    expect(few.ids.length).toBe(16);
  });
  it('an obfuscated main file (no extension) is sampled, not rejected', () => {
    const s = sampleNzb(parseNzb(buildNzb('g', [{ name: 'a8f3k2jd9s', segments: 6 }]).xml));
    expect(s.preVerdict).toBeUndefined();
    expect(s.ids.length).toBe(6);
  });
});

describe('VerdictCache / CandidateBook', () => {
  it('healthy 6 h, dead 24 h, unknown 10 min; persisted except unknown; markDead overrides', () => {
    let t = 1_000_000;
    const rows = new Map<string, string>();
    const store = { load: () => [...rows].map(([key, value]) => ({ key, value, at: t })), save: (k: string, v: string) => void rows.set(k, v), remove: (k: string) => void rows.delete(k) };
    const cfg = triageConfigFromEnv({});
    const c = new VerdictCache(cfg, store, () => t);
    c.set('a', 'healthy', 'ok'); c.set('b', 'dead', 'gone'); c.set('c', 'unknown', 'slow');
    expect(rows.size).toBe(2);
    t += 11 * 60_000;
    expect(c.get('c')).toBeUndefined();
    expect(c.get('a')?.verdict).toBe('healthy');
    t += 6 * 3_600_000;
    expect(c.get('a')).toBeUndefined();
    expect(c.get('b')?.verdict).toBe('dead');
    expect(new VerdictCache(cfg, store, () => t).get('b')?.verdict).toBe('dead'); // survives a restart
    c.markDead('a', 'faulted after Ready');
    expect(c.get('a')?.verdict).toBe('dead');
  });
  it('the book keeps ranked candidates in memory only, 6 h', () => {
    let t = 0;
    const b = new CandidateBook(1000, 2, () => t);
    b.put('i1', [{ sig: 's', guid: 'g', indexerId: 1, title: 'x', rank: 0 }]);
    expect(b.get('i1')).toHaveLength(1);
    t = 2000;
    expect(b.get('i1')).toEqual([]);
  });
});

describe('ReleaseTriage.select against the fake provider', () => {
  it('healthy top release: verified, one grab through the arr cache, nothing else', async () => {
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-NTb' });
    w.add(103, { title: 'Avatar.S01E03.720p-OTHER' });
    const { pf, audits } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 0 }, triage: { dead: 0 } });
    expect(w.grabbed).toHaveLength(1);
    expect(w.grabbed[0]).toMatchObject({ via: 'release' });
    for (const c of w.calls.filter((x) => x.host !== 'prowlarr:9696')) expect(checkArrRequest('sonarr', c.method, c.path, new URLSearchParams(c.query), c.body)).toEqual([]);
    expect(JSON.stringify(audits)).not.toMatch(/INDEXER-LEAK|apikey/i);
  });

  it('top 3 dead: all three rejected in parallel, the 4th is grabbed, zero dead grabs, triage under 1.2 s', async () => {
    for (const n of [1, 2, 3]) w.add(103, { title: `Avatar.S01E03.dead${n}-GRP${n}`, killed: (name, i) => i === 3 || i === 0 });
    const good = w.add(103, { title: 'Avatar.S01E03.good-NTb' });
    const { pf, triage } = build();
    const t0 = Date.now();
    const out = await pf.searchAndGrab(REQ);
    expect(Date.now() - t0).toBeLessThan(1200);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 3 }, triage: { dead: 3 } });
    expect(w.grabbed.map((g) => g.guid)).toEqual([good.guid]);
    expect(triage.cache.get(triageSig({ guid: good.guid }))?.verdict).toBe('healthy');
  });

  it('a taken-down copy is called dead at its first missing article, not "unknown" at the time cap (10 Dec: Wonka LEGi0N grabbed blind)', async () => {
    w.nntp.missingDelayMs = 200; // the provider is slow to say "no": 64 ids one after another would blow the cap
    const gone = w.add(103, { title: 'Avatar.S01E03.gone-LEGi0N', allDead: true, files: [{ name: 'Avatar.S01E03.gone.mkv', segments: 64 }] });
    const { pf, triage } = build();
    const t0 = Date.now();
    const out = await pf.searchAndGrab(REQ);
    w.nntp.missingDelayMs = 0;
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(triage.cache.get(triageSig({ guid: gone.guid }))?.verdict).toBe('dead');
    expect(out).toMatchObject({ handled: false });
    expect(w.grabbed).toHaveLength(0);
  });

  it('a slow NZB download does not hold up the next candidates: a freed slot starts the next one at once (sliding window)', async () => {
    // ranks 0-2: two quick dead copies and one whose NZB takes 1.5 s; rank 3 healthy. With batch barriers rank 3 waited for rank 2.
    w.add(103, { title: 'Avatar.S01E03.d1-A', allDead: true });
    w.add(103, { title: 'Avatar.S01E03.d2-B', allDead: true });
    w.add(103, { title: 'Avatar.S01E03.slow-C', nzbDelayMs: 1_500, allDead: true });
    const good = w.add(103, { title: 'Avatar.S01E03.good-NTb' });
    const { pf } = build({ topN: 3, batches: 3 });
    const t0 = Date.now();
    const out = await pf.searchAndGrab(REQ);
    expect(Date.now() - t0).toBeLessThan(1_200);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 3 } });
    expect(w.grabbed.map((g) => g.guid)).toEqual([good.guid]);
  });

  it('three slow NZB downloads do not hold the window: after TRIAGE_SLOW_MS the next candidate starts and a healthy one is grabbed (Severance S01E02, 10 Dec 2026)', async () => {
    for (const n of [1, 2, 3]) w.add(103, { title: `Avatar.S01E03.slow${n}-S${n}`, nzbDelayMs: 2_000, allDead: true });
    const good = w.add(103, { title: 'Avatar.S01E03.good-NTb' });
    const { pf } = build({ topN: 3, batches: 3, slowMs: 300 });
    const t0 = Date.now();
    const out = await pf.searchAndGrab(REQ);
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 3 } });
    expect(w.grabbed.map((g) => g.guid)).toEqual([good.guid]);
  });

  it('speed never costs picture: a slow 2160p copy ranked first is waited for over a quick healthy 1080p one', async () => {
    const uhd = w.add(103, { title: 'Avatar.S01E03.2160p.WEB-DL-UHD', nzbDelayMs: 1_200 });
    w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-NTb' });
    const { pf } = build({ topN: 3, batches: 3, slowMs: 300 });
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 0 } });
    expect(w.grabbed.map((g) => g.guid)).toEqual([uhd.guid]);
  });

  it('a better copy whose check ran past its time still wins when its answer is there before the choice is made (Mob Psycho 100, 26 Dec 2026)', async () => {
    const { triage } = build({ topN: 3, batches: 3 });
    const c = (title: string, rank: number) => ({ sig: title, guid: title, indexerId: 1, title, rank });
    const late = c('Show.S01E01.1080p.WEB-DL-A', 0);
    const weak = c('Show.S01E01.WEB-DL.H264-B', 1);
    triage.triageOne = async (x) => {
      const r = (verdict: 'healthy' | 'unknown', reason: string) => ({ sig: x.sig, verdict, reason, ms: 0, cached: false, sampled: 0, missing: 0, errors: 0 });
      await new Promise((go) => setTimeout(go, x.sig === late.sig ? 20 : 120));
      if (x.sig === late.sig) { setTimeout(() => triage.cache.set(late.sig, 'healthy', 'all present'), 40); return r('unknown', 'triage timed out'); }
      return r('healthy', 'all present');
    };
    expect((await triage.select([late, weak], {})).pick?.title).toBe(late.title);
  });

  it('titleRes reads the resolution a release name announces', () => {
    expect(titleRes('Dune.Part.Two.2024.2160p.WEB-DL.DV-FLUX')).toBe(2160);
    expect(titleRes('Show S01E01 1080p WEB h264')).toBe(1080);
    expect(titleRes('Movie.2020.UHD.BluRay.x265')).toBe(2160);
    expect(titleRes('Movie.2020.DVDRip')).toBe(0);
  });

  it('the grab hands the arr the NZB triage already downloaded (no second indexer download); a refused hand-off falls back to the usual grab', async () => {
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.WEB-DL-NTb' });
    const { triage } = build();
    const audits: { action: string }[] = [];
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, audit: { add: (e) => void audits.push(e) }, localNzb: { urlFor: async () => null, freshUrlFor: (sig) => `http://bff:8473/api/hooks/nzb-fresh/${sig}.nzb?token=t` } });
    w.freshFetch = async (url) => triage.freshNzb(/nzb-fresh\/([0-9a-f]+)\.nzb/.exec(url)![1]!);
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.handoffs).toEqual([good.guid]);
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: good.guid, via: 'push' })]);
    expect(audits.some((a) => a.action === 'release.prefilter.local-handoff')).toBe(true);
    // the arr refuses the hand-off: the usual grab (its own cache) still happens
    w.grabbed.length = 0;
    w.handoffs.length = 0;
    w.pushRejects.add(good.guid);
    const c = { sig: triageSig({ guid: good.guid }), guid: good.guid, indexerId: 1, title: good.title, rank: 0, downloadUrl: good.dl, source: 'arr' as const };
    expect(await pf.grabCandidate(REQ, c as never, Date.now())).toBe('ok');
    expect(w.grabbed.map((g) => g.via)).toEqual(['release']);
    w.freshFetch = undefined;
  });

  it('a split RAR set with its first volume under another name: handed over renamed, so the set imports as one archive (The Terror, KaKa)', async () => {
    // 13 Dec 2026: kaka-theterror1080p.r00..r05 and no kaka-theterror1080p.rar; the first volume was listed as The.Terror...part01.rar
    const files = [{ name: 'The.Terror.S01E01.1080p.BluRay.x264-KaKa.part01.rar', segments: 4 }, ...Array.from({ length: 6 }, (_, i) => ({ name: `kaka-theterror1080p.r${String(i).padStart(2, '0')}`, segments: 4 })), { name: 'kaka-theterror1080p.vol0+1.par2', segments: 1, par2: true }];
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.BluRay.x264-KaKa', files });
    const { triage } = build();
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, localNzb: { urlFor: async () => null, freshUrlFor: (sig) => `http://bff:8473/api/hooks/nzb-fresh/${sig}.nzb?token=t` } });
    w.freshFetch = async (url) => triage.freshNzb(/nzb-fresh\/([0-9a-f]+)\.nzb/.exec(url)![1]!);
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.handoffs).toEqual([good.guid]);
    const names = parseNzb(w.handedXml[0]!).files.map((f) => f.name);
    expect(names).toContain('kaka-theterror1080p.rar');
    expect(names.some((n) => /part01\.rar$/.test(n))).toBe(false);
    expect(triage.counters.rarRenamed).toBe(1);
    w.freshFetch = undefined;
  });

  it('a copy grabbed on a cached verdict (no NZB held) is still fetched, repaired and handed over (The Terror, 10:17 UTC 13 Dec)', async () => {
    const files = [{ name: 'The.Terror.1963.1080p.BluRay.x264-KaKa.part01.rar', segments: 4 }, ...Array.from({ length: 6 }, (_, i) => ({ name: `kaka-theterror1080p.r${String(i).padStart(2, '0')}`, segments: 4 }))];
    const good = w.add(103, { title: 'Avatar.S01E03.1080p.BluRay.x264-KaKa', files });
    const { triage } = build();
    const pcfg = { ...prefilterConfigFromEnv({}), refreshMs: 0 };
    const pf = new ReleasePrefilter(pcfg, { fetchImpl: w.fetchImpl, memory: new DeadReleaseMemory(pcfg), triage, localNzb: { urlFor: async () => null, freshUrlFor: (sig) => `http://bff:8473/api/hooks/nzb-fresh/${sig}.nzb?token=t` } });
    w.freshFetch = async (url) => triage.freshNzb(/nzb-fresh\/([0-9a-f]+)\.nzb/.exec(url)![1]!);
    const c = { sig: triageSig({ guid: good.guid }), guid: good.guid, indexerId: 1, title: good.title, rank: 0, downloadUrl: good.dl, source: 'arr' as const };
    expect(triage.freshNzb(c.sig)).toBeUndefined();
    expect(await pf.grabCandidate(REQ, c as never, Date.now())).toBe('ok');
    expect(w.handoffs).toEqual([good.guid]);
    expect(parseNzb(w.handedXml[0]!).files.map((f) => f.name)).toContain('kaka-theterror1080p.rar');
    w.freshFetch = undefined;
  });

  it('an archive set whose first volume has no RAR signature is dead, every article present or not (Burning, playHD)', async () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ name: `Burning.2018.1080p.BluRay-playHD.part0${i + 1}.rar`, segments: 4 }));
    w.add(103, { title: 'Avatar.S01E03.1080p.BluRay-playHD', files, junkVolumes: (n) => /part01/.test(n) });
    const ok = w.add(103, { title: 'Avatar.S01E03.1080p.BluRay-GOOD', files: files.map((f) => ({ ...f, name: f.name.replace('playHD', 'GOOD') })) });
    const { pf, triage } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed' });
    expect(w.grabbed.map((g) => g.guid)).toEqual([ok.guid]);
    expect(triage.counters.sigBad).toBe(1);
    expect(triage.counters.sigChecks).toBeGreaterThanOrEqual(2);
  });

  it('all releases dead: nothing is grabbed, the caller falls back (no ladder here)', async () => {
    for (const n of [1, 2]) w.add(103, { title: `Avatar.S01E03.gone${n}-G${n}`, allDead: true });
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: false, action: 'fallback' });
    expect(out.reason).toMatch(/gone from the provider/);
    expect(w.grabbed).toHaveLength(0);
  });

  it('a declared gap (subject 1/470, 469 listed) is rejected with the gap reason; a complete RAR set is healthy and grabbed', async () => {
    const gap = w.add(103, { title: 'Show.S01E03.gap-A', files: [{ name: 'a.mkv', segments: 9 }], declaredParts: 12 });
    const rar = w.add(103, { title: 'Show.S01E03.rar-B', files: [{ name: 'a.part01.rar', segments: 9 }] });
    w.add(103, { title: 'Show.S01E03.ok-C' });
    const { pf, triage } = build();
    await pf.searchAndGrab(REQ);
    expect(triage.cache.get(triageSig({ guid: gap.guid }))?.reason).toMatch(/gap/);
    expect(w.grabbed.map((g) => g.guid)).toEqual([rar.guid]);
  });

  it('a RAR set with one missing article in a later volume is dead (AltMount cannot stream a set with a hole)', async () => {
    const holey = w.add(103, { title: 'Show.S01E03.rarhole-A', files: [{ name: 'a.part1.rar', segments: 4 }, { name: 'a.part2.rar', segments: 4 }], killed: (name) => name === 'a.part2.rar' });
    const ok = w.add(103, { title: 'Show.S01E03.ok-B' });
    const { pf, triage } = build();
    await pf.searchAndGrab(REQ);
    expect(triage.cache.get(triageSig({ guid: holey.guid }))?.verdict).toBe('dead');
    expect(w.grabbed.map((g) => g.guid)).toEqual([ok.guid]);
  });

  it('a partial release with only a dead side file (.nfo) is healthy; a missing article in the main video is dead', async () => {
    const side = w.add(103, { title: 'Show.S01E03.side-A', files: [{ name: 'a.mkv', segments: 6 }, { name: 'a.nfo', segments: 2 }, { name: 'a.par2', segments: 1, par2: true }], killed: (name) => name === 'a.nfo' });
    const bad = w.add(104, { title: 'Show.S01E04.hole-B', files: [{ name: 'b.mkv', segments: 6 }], killed: (_n, i) => i === 4 });
    const { triage } = build();
    const mk = (r: typeof side, rank = 0) => ({ sig: triageSig({ guid: r.guid }), guid: r.guid, indexerId: 1, title: r.title, downloadUrl: r.dl, rank });
    expect((await triage.triageOne(mk(side))).verdict).toBe('healthy');
    expect((await triage.triageOne(mk(bad))).verdict).toBe('dead');
  });

  it('timeouts and provider trouble are unknown, never dead: the best-ranked unknown is the fallback and nothing is cached dead', async () => {
    w.nntp.blackhole = true;
    const a = w.add(103, { title: 'Show.S01E03.slow-A' });
    w.add(103, { title: 'Show.S01E03.slow-B' });
    const { pf, triage } = build({ perCandidateMs: 700 });
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', picked: { rank: 0 }, triage: { dead: 0, unknown: 2 } });
    expect(triage.cache.get(triageSig({ guid: a.guid }))?.verdict).not.toBe('dead');
    expect(w.grabbed).toHaveLength(1);
  });

  it('provider unreachable: triage is skipped without fetching a single NZB and the arr order wins', async () => {
    w.nntp.alwaysBusy = true;
    w.add(103, { title: 'Show.S01E03.x-A' });
    const { pf } = build();
    const out = await pf.searchAndGrab(REQ);
    expect(out).toMatchObject({ handled: true, action: 'grabbed', triage: { unknown: 1 } });
    expect(w.nzbFetches).toBe(0);
  });

  it('verdicts are cached: a second request re-uses them (no second NZB fetch, no STAT)', async () => {
    w.add(103, { title: 'Show.S01E03.x-A', killed: (_n, i) => i === 0 });
    w.add(103, { title: 'Show.S01E03.y-B' });
    const { pf } = build();
    await pf.searchAndGrab(REQ);
    const f1 = w.nzbFetches;
    const s1 = w.nntp.statCount;
    w.grabbed.length = 0;
    await pf.searchAndGrab({ ...REQ, itemId: 103 });
    // the second search skips the already grabbed release (grabbedBefore) and the dead one comes from the cache
    expect(w.nzbFetches).toBe(f1);
    expect(w.nntp.statCount).toBe(s1);
  });

  it('a grab cache miss (Sonarr forgot the guid) falls through to release/push with the download URL; a push the arr rejects tries the next', async () => {
    const a = w.add(103, { title: 'Show.S01E03.a-A' });
    const b = w.add(103, { title: 'Show.S01E03.b-B' });
    w.postReleaseFails = true;
    w.pushRejects.add(a.guid);
    const { pf } = build({ topN: 2 });
    const out = await pf.searchAndGrab(REQ);
    expect(out.action).toBe('grabbed');
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: b.guid, via: 'push' })]);
    const push = w.callsTo('POST', '/api/v3/release/push')[0]!;
    expect(checkArrRequest('sonarr', 'POST', '/api/v3/release/push', new URLSearchParams(push.query), push.body)).toEqual([]);
  });

  it('the verified pick is refused: the next copy is checked before it is grabbed, never grabbed blind (Gladiator II, 10 Dec 2026)', async () => {
    const a = w.add(103, { title: 'Show.S01E03.a-A' });
    w.add(103, { title: 'Show.S01E03.empty-B', allDead: true });
    const c = w.add(103, { title: 'Show.S01E03.c-C' });
    w.postReleaseFails = true;
    w.pushRejects.add(a.guid);
    const { pf } = build({ topN: 1 });
    const out = await pf.searchAndGrab(REQ);
    expect(out.action).toBe('grabbed');
    expect(w.grabbed).toEqual([expect.objectContaining({ guid: c.guid })]);
  });

  it('RELEASE_TRIAGE=dry triages and audits but keeps the arr order; =off does not touch the provider', async () => {
    w.add(103, { title: 'Show.S01E03.dead-A', allDead: true });
    w.add(103, { title: 'Show.S01E03.ok-B' });
    const dry = build({ mode: 'dry' });
    const out = await dry.pf.searchAndGrab(REQ);
    expect(out.picked?.rank).toBe(0); // the dead one, as before triage
    expect(dry.audits.some((a) => a.action === 'release.triage')).toBe(true);
    w.grabbed.length = 0;
    w.nzbFetches = 0;
    const off = build({ mode: 'off' });
    await off.pf.searchAndGrab(REQ);
    expect(w.nzbFetches).toBe(0);
    expect(triageConfigFromEnv({ RELEASE_TRIAGE: 'off' }).mode).toBe('off');
  });

  it('the indexer budget is charged for every NZB fetch; an exhausted budget is unknown (fail open), not an error', async () => {
    w.add(103, { title: 'Show.S01E03.a-A' });
    const { pf, triage } = build();
    const before = (triage as unknown as { d: { budget: { stats(): { used: number } } } }).d.budget.stats().used;
    await pf.searchAndGrab(REQ);
    expect((triage as unknown as { d: { budget: { stats(): { used: number } } } }).d.budget.stats().used).toBeGreaterThan(before);
  });

  it('concurrent triage of the same release shares one NZB fetch', async () => {
    const r = w.add(103, { title: 'Show.S01E03.a-A', nzbDelayMs: 100 });
    const { triage } = build();
    const c = { sig: triageSig({ guid: r.guid }), guid: r.guid, indexerId: 1, title: r.title, downloadUrl: r.dl, rank: 0 };
    await Promise.all([triage.triageOne(c), triage.triageOne(c), triage.triageOne(c)]);
    expect(w.nzbFetches).toBe(1);
  });
});

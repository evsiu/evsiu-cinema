// Deterministic simulation of the whole guard chain: a fake Sonarr that keeps real state, AltMount-like imports (fast-fail false negatives,
// degraded and disguised files), the real Healer / BlocklistAuditor / Verifier and fake ffprobe / ffmpeg runners. A virtual clock, no sleeps.
//
// Invariant under test: a corrupted or malicious file is NEVER available once the verifier has looked at it (VERIFY_MODE=on), a good file
// ends up available, a transiently failed release gets exactly one more chance, a truly dead one never does.
import { describe, expect, it } from 'vitest';
import { BlocklistAuditor, MemoryRetryStore, blocklistRetryConfigFromEnv } from '../../server/src/pipeline/blocklist-audit';
import { Healer, healerConfigFromEnv } from '../../server/src/pipeline/healer';
import { pipelineStats } from '../../server/src/pipeline/pipeline-stats';
import { MemoryVerifyStore, Verifier, verifyConfigFromEnv } from '../../server/src/pipeline/verify';
import { FakeArr, FakeFs, type FileKind } from './pipeline-fakes';

const T0 = Date.parse('2026-11-02T06:00:00Z');
const MIN = 60_000;
const FASTFAIL = 'fast-fail segment check failed: no regular files were successfully processed (all files failed validation)';

type Behavior = 'transient' | 'always-fastfail' | 'healthy' | 'degraded' | 'exe-as-mkv' | 'exe-ext';
interface Release { title: string; behavior: Behavior }

function sim(opts: { verifyMode?: 'on' | 'dry' | 'off' } = {}) {
  let now = T0;
  const arr = new FakeArr(() => now);
  const fs = new FakeFs();
  const audits: { action: string; target?: string; detail?: Record<string, unknown>; at: string }[] = [];
  const auditApi = { add: (e: { action: string; target?: string; detail?: Record<string, unknown> }) => void audits.push({ ...e, at: new Date(now).toISOString() }), list: () => [...audits].reverse() };
  const e = { url: 'http://sonarr', apiKey: 'k' };
  const healer = new Healer({ ...healerConfigFromEnv({}), confirmSec: 0 }, { instances: [{ name: 'sonarr', kind: 'sonarr', e }], fetchImpl: arr.fetch, now: () => now, sleep: async () => undefined });
  const auditor = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({}) }, {
    instances: [{ name: 'sonarr', kind: 'sonarr', e }], fetchImpl: arr.fetch, store: new MemoryRetryStore(), now: () => now, audit: auditApi,
    prober: { probe: async (entry) => (entry.sourceTitle === 'R-dead' ? { verdict: 'dead', reason: '40/40 missing', segments: 40, missing: 40, errors: 0, par2: 1, longestRun: 40, bodyChecked: 0, bodyBad: 0 } : { verdict: 'alive', reason: 'all present', segments: 40, missing: 0, errors: 0, par2: 1, longestRun: 0, bodyChecked: 3, bodyBad: 0 }) },
  });
  const verifier = new Verifier({ ...verifyConfigFromEnv({ VERIFY_MODE: opts.verifyMode ?? 'on' }), minAgeSec: 0 }, {
    listFiles: () => healer.files(), heal: (f) => healer.heal(f), runner: fs.runner, store: new MemoryVerifyStore(), now: () => now, audit: auditApi,
  });

  // ---- the world: episodes and what the indexers offer ----
  const releases = new Map<number, Release[]>();
  const kinds = new Map<string, FileKind | 'exe-ext'>();
  const attempts = new Map<string, number>();
  const pending: { due: number; epId: number; rel: Release; downloadId: string }[] = [];
  let ids = 1;
  const addEpisode = (id: number, rels: Release[]) => {
    arr.episodes.set(id, { id, seriesId: 1, seasonNumber: 1, episodeNumber: id, monitored: true, hasFile: false, runtime: 22 });
    releases.set(id, rels);
  };
  const key = (r: Release) => `nzbgeek|${r.title}`.toLowerCase();
  arr.onCommand = (c) => {
    for (const epId of c.episodeIds ?? []) {
      const ep = arr.episodes.get(epId);
      if (!ep || ep.hasFile || !ep.monitored) continue;
      if (pending.some((p) => p.epId === epId)) continue; // already downloading
      const blocked = new Set(arr.blocklist.map((b) => `${b.indexer}|${b.sourceTitle}`.toLowerCase()));
      const rel = (releases.get(epId) ?? []).find((r) => !blocked.has(key(r)));
      if (!rel) continue; // "no release": the title stays unavailable
      const downloadId = `dl${ids++}`;
      arr.history.push({ id: arr.nextId++, eventType: 'grabbed', episodeId: epId, sourceTitle: rel.title, date: new Date(now).toISOString(), downloadId });
      pending.push({ due: now + MIN, epId, rel, downloadId });
    }
  };
  arr.onFileDeleted = (p) => fs.files.delete(p);
  const importDue = () => {
    for (const p of pending.filter((x) => x.due <= now)) {
      pending.splice(pending.indexOf(p), 1);
      const n = (attempts.get(p.rel.title) ?? 0) + 1;
      attempts.set(p.rel.title, n);
      const failed = p.rel.behavior === 'always-fastfail' || (p.rel.behavior === 'transient' && n === 1);
      const iso = new Date(now).toISOString();
      if (failed) {
        arr.history.push({ id: arr.nextId++, eventType: 'downloadFailed', episodeId: p.epId, sourceTitle: p.rel.title, date: iso, downloadId: p.downloadId, data: { message: FASTFAIL } });
        arr.blocklist.push({ id: arr.nextId++, sourceTitle: p.rel.title, indexer: 'nzbgeek', message: FASTFAIL, date: iso, seriesId: 1, episodeIds: [p.epId] });
        continue;
      }
      const ext = p.rel.behavior === 'exe-ext' ? 'exe' : 'mkv';
      const path = `/tv/Avatar/S01/Avatar.S01E${String(p.epId).padStart(2, '0')}.${ext}`;
      const kind: FileKind = p.rel.behavior === 'degraded' ? 'degraded' : p.rel.behavior === 'exe-as-mkv' ? 'exe' : 'healthy';
      fs.files.set(path, { kind, size: 335_000_000, runtime: 22 });
      kinds.set(path, kind);
      const fileId = ids++;
      arr.files.set(fileId, { id: fileId, path, dateAdded: iso, episodeIds: [p.epId] });
      const ep = arr.episodes.get(p.epId)!;
      ep.hasFile = true;
      ep.episodeFileId = fileId;
      arr.history.push({ id: arr.nextId++, eventType: 'downloadFolderImported', episodeId: p.epId, sourceTitle: p.rel.title, date: iso, downloadId: p.downloadId });
    }
  };
  /** what the UI would say: the file exists in the arr's library, and the gate lets it through */
  const available = (path: string) => fs.files.has(path) && [...arr.files.values()].some((f) => f.path === path) && verifier.allows(path);

  const everAvailable = new Set<string>();
  const run = async (minutes: number, onTick?: (m: number) => void) => {
    for (let m = 0; m <= minutes; m++) {
      now = T0 + m * MIN;
      importDue();
      if (m % 10 === 0 && m > 0) await auditor.sweep();
      await verifier.sweep();
      for (const p of fs.files.keys()) if (available(p)) everAvailable.add(p);
      onTick?.(m);
    }
  };
  return { arr, fs, audits, auditApi, healer, auditor, verifier, addEpisode, kinds, everAvailable, available, run, searchAll: () => arr.onCommand?.({ name: 'EpisodeSearch', episodeIds: [...arr.episodes.keys()] }), now: () => now };
}

describe('pipeline simulation (VERIFY_MODE=on)', () => {
  it('transient fast-fail -> one retry -> imported; dead release stays dead; degraded and disguised files never become available; a healthy file does', async () => {
    const s = sim();
    s.addEpisode(11, [{ title: 'R-transient', behavior: 'transient' }]);
    s.addEpisode(12, [{ title: 'R-dead', behavior: 'always-fastfail' }]);
    s.addEpisode(13, [{ title: 'R-degraded', behavior: 'degraded' }]);
    s.addEpisode(14, [{ title: 'R-exe', behavior: 'exe-as-mkv' }]);
    s.addEpisode(15, [{ title: 'R-exe2', behavior: 'exe-ext' }]);
    s.addEpisode(16, [{ title: 'R-healthy', behavior: 'healthy' }]);
    s.addEpisode(17, [{ title: 'R-flaky', behavior: 'always-fastfail' }]);
    s.searchAll();

    const bad = (p: string) => ['degraded', 'exe'].includes(String(s.kinds.get(p))) || p.endsWith('.exe');
    const violations: string[] = [];
    await s.run(120, (m) => {
      for (const [p] of s.fs.files) if (bad(p) && s.available(p)) violations.push(`${m}min ${p}`);
    });
    expect(violations).toEqual([]);

    // nothing bad was ever available; the good ones were
    expect([...s.everAvailable].filter(bad)).toEqual([]);
    expect([...s.everAvailable].sort()).toEqual(['/tv/Avatar/S01/Avatar.S01E11.mkv', '/tv/Avatar/S01/Avatar.S01E16.mkv']);

    // E11: the false negative got one more chance (and only one) and then imported
    const bl = s.arr.blocklist.map((b) => b.sourceTitle).sort();
    expect(bl).not.toContain('R-transient');
    const retries = s.audits.filter((a) => a.action === 'blocklist.retry' || a.action.startsWith('blocklist.verified-'));
    expect(retries.filter((a) => a.target === 'R-transient' && a.detail?.outcome === 'alive')).toHaveLength(1);
    expect(s.arr.episodes.get(11)?.hasFile).toBe(true);

    // E12: truly gone -> probed dead, never un-blocklisted, no file
    expect(bl).toContain('R-dead');
    expect(retries.find((a) => a.target === 'R-dead')?.detail?.outcome).toBe('dead');
    expect(s.arr.episodes.get(12)?.hasFile).toBe(false);

    // E17: failed again after its single retry -> blocklisted for good (one DELETE only)
    expect(bl).toContain('R-flaky');
    // (with a prober the one-retry rule is the alive-loop guard: verified alive at most maxAlive times a day, then left for a human)
    const flaky = retries.filter((a) => a.target === 'R-flaky' && a.detail?.outcome === 'alive').length;
    expect(flaky).toBeGreaterThanOrEqual(1);
    expect(flaky).toBeLessThanOrEqual(3);
    expect(s.arr.episodes.get(17)?.hasFile).toBe(false);

    // E13 degraded: caught by the sampled decode, healed (blocklisted by the healer, file deleted), audited
    expect(s.audits.some((a) => a.action === 'verify.fail' && String(a.detail?.reason).includes('decode error'))).toBe(true);
    expect(bl).toContain('R-degraded');
    expect(s.arr.episodes.get(13)?.hasFile).toBe(false);

    // E14 / E15: disguised executables -> malware-suspect, never reached ffprobe, deleted and blocklisted
    expect(s.audits.filter((a) => a.action === 'verify.malware-suspect')).toHaveLength(2);
    expect(bl).toEqual(expect.arrayContaining(['R-exe', 'R-exe2']));
    expect(s.fs.probes.filter((p) => p.endsWith('E14.mkv') || p.endsWith('.exe'))).toEqual([]);
    expect(s.fs.files.size).toBe(2);

    // E16 healthy: verified once, available
    expect(s.verifier.record('/tv/Avatar/S01/Avatar.S01E16.mkv')?.status).toBe('pass');

    // the counters the admin endpoint shows
    const st = (await pipelineStats({ instances: [{ name: 'sonarr', e: { url: 'http://sonarr', apiKey: 'k' } }], fetchImpl: s.arr.fetch, audit: s.auditApi, verifier: s.verifier, blocklist: s.auditor, now: () => s.now() })) as { imports: { ok: number; failed: number; fastFail: number; fastFailRate: number; medianGrabToReadySec: number }; blocklist: { retried: number; deadAfterProbe: number }; verify: { pass: number; fail: number; malware: number; audit: { malwareSuspect: number } } };
    expect(st.imports.ok).toBeGreaterThanOrEqual(5);
    expect(st.imports.fastFail).toBeGreaterThanOrEqual(3);
    expect(st.imports.fastFailRate).toBeGreaterThan(0);
    expect(st.imports.medianGrabToReadySec).toBe(60);
    expect(st.blocklist.retried).toBe(3); // R-transient once, R-flaky twice: its second alive-then-failed is final (verified-alive-but-unimportable, never probed again)
    expect(st.blocklist.deadAfterProbe).toBe(1);
    expect(st.verify.audit.malwareSuspect).toBe(2);
    expect(st.verify.pass).toBeGreaterThanOrEqual(2);
  });

  it('without the retry the false negative stays blocklisted forever (the problem being fixed)', async () => {
    const s = sim();
    s.addEpisode(11, [{ title: 'R-transient', behavior: 'transient' }]);
    s.searchAll();
    const off = new BlocklistAuditor({ ...blocklistRetryConfigFromEnv({ BLOCKLIST_RETRY: 'off' }) }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://sonarr', apiKey: 'k' } }], fetchImpl: s.arr.fetch, store: new MemoryRetryStore() });
    expect(off.enabled).toBe(false);
    await s.run(5);
    expect(s.arr.episodes.get(11)?.hasFile).toBe(false);
    expect(s.arr.blocklist).toHaveLength(1);
  });

  it('dry mode reports the bad files but, by design, does not hide or heal them', async () => {
    const s = sim({ verifyMode: 'dry' });
    s.addEpisode(13, [{ title: 'R-degraded', behavior: 'degraded' }]);
    s.searchAll();
    await s.run(15);
    expect(s.audits.some((a) => a.action === 'verify.fail.dry')).toBe(true);
    expect(s.arr.episodes.get(13)?.hasFile).toBe(true);
    expect(s.verifier.allows('/tv/Avatar/S01/Avatar.S01E13.mkv')).toBe(true);
  });

  it('a verdict is reached within the grace period, so the exposure window is bounded by the sweep interval', async () => {
    const s = sim();
    s.addEpisode(13, [{ title: 'R-degraded', behavior: 'degraded' }]);
    s.searchAll();
    let firstFlagged = -1;
    let imported = -1;
    await s.run(10, (m) => {
      if (imported < 0 && s.arr.history.some((h) => h.eventType === 'downloadFolderImported')) imported = m;
      if (firstFlagged < 0 && s.verifier.record('/tv/Avatar/S01/Avatar.S01E13.mkv')?.status === 'fail') firstFlagged = m;
    });
    expect(imported).toBe(1);
    expect(firstFlagged).toBe(imported);
  });
});

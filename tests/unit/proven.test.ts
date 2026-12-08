import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HeadStore, type CacheAdvisor, type HeadCandidate } from '../../server/src/playback/headstore';
import { Healer, type HealerConfig, type LibFile } from '../../server/src/pipeline/healer';
import { MemoryProvenKv, ProvenStore, classifyFault, provenConfigFromEnv, type CheckResult, type ProvenConfig, type ProvenDeps } from '../../server/src/pipeline/proven';
import { RecoveryPolicy } from '../../shared/player-recovery';

const T0 = Date.parse('2026-11-02T08:00:00Z');
const MIN = 60_000;
const DAY = 86_400_000;

const ep = (n: number, o: Partial<LibFile> = {}): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 1, tmdbId: 99, title: 'Avatar', fileId: 100 + n, path: `/tv/Avatar/S01/e${n}.mkv`, importedAt: T0 - 30 * DAY, episodeIds: [700 + n], label: `Avatar S01E${n}`, episodes: [{ season: 1, episode: n }], ...o });
const movie = (o: Partial<LibFile> = {}): LibFile => ({ app: 'radarr', kind: 'radarr', parentId: 5, tmdbId: 55, title: 'Heat', fileId: 9, path: '/movies/Heat (1995)/heat.mkv', importedAt: T0 - 40 * DAY, episodeIds: [], label: 'Heat (1995)', ...o });
const jf = (f: LibFile) => f.path.replace('/tv/', '/media/tv/').replace('/movies/', '/media/movies/'); // Jellyfin's roots differ, the last segments agree

interface Rig {
  p: ProvenStore;
  clock: { t: number };
  files: LibFile[];
  demoted: { f: LibFile; reason: string }[];
  changed: string[][];
  checks: { n: number; answers: CheckResult[] };
  nntp: { verdict: 'dead' | 'alive' | 'unknown' | undefined; calls: number };
  streaming: { on: boolean };
  audit: string[];
}

function rig(files: LibFile[], cfg: Partial<ProvenConfig> = {}, extra: Partial<ProvenDeps> = {}): Rig {
  const clock = { t: T0 };
  const r: Rig = { p: undefined as unknown as ProvenStore, clock, files, demoted: [], changed: [], checks: { n: 0, answers: [] }, nntp: { verdict: undefined, calls: 0 }, streaming: { on: false }, audit: [] };
  r.p = new ProvenStore({ ...provenConfigFromEnv({}), ...cfg }, {
    kv: new MemoryProvenKv(),
    listFiles: async () => r.files,
    decodeCheck: async () => (r.checks.n++, r.checks.answers.shift() ?? 'ok'),
    nntpVerdict: async () => (r.nntp.calls++, r.nntp.verdict ?? 'unknown'),
    demote: async (f, reason) => void r.demoted.push({ f, reason }),
    streaming: () => r.streaming.on,
    onChange: (k) => r.changed.push(k),
    audit: { add: (e) => void r.audit.push(e.action) },
    now: () => clock.t,
    ...extra,
  });
  return r;
}

/** one play: start, then 10-second progress reports for `sec` seconds of real time */
async function play(r: Rig, f: LibFile, sid: string, sec: number, user = 'u1', jfItem = `item-${f.fileId}`) {
  r.p.beginPlay({ playSessionId: sid, userId: user, itemId: jfItem, jfPath: jf(f) });
  await r.p.report(sid, 0, 'start');
  for (let s = 10; s <= sec; s += 10) {
    r.clock.t += 10_000;
    await r.p.report(sid, s, 'progress');
  }
}

const settle = () => new Promise((res) => setTimeout(res, 5));

describe('config', () => {
  it('safe defaults', () => {
    const c = provenConfigFromEnv({});
    expect([c.mode, c.playedSec, c.faultSessions, c.demote, c.reverify, c.reverifyPerDay, c.reverifyAgeMs / DAY, c.replacingMs / 3_600_000]).toEqual(['on', 300, 2, 'on', 'on', 8, 14, 3]);
    const d = provenConfigFromEnv({ PROVEN: 'off', PROVEN_DEMOTE: 'dry', PROVEN_FAULT_SESSIONS: '1', PROVEN_REVERIFY: 'off', PROVEN_REVERIFY_PER_DAY: '3' });
    // two fresh sessions is a floor: one session can never demote
    expect([d.mode, d.demote, d.faultSessions, d.reverify, d.reverifyPerDay]).toEqual(['off', 'dry', 2, 'off', 3]);
  });
});

describe('fault classification: file faults vs slowness', () => {
  it('decode / media errors are file faults', () => {
    expect(classifyFault({ kind: 'decode' })).toBe('file');
    expect(classifyFault({ kind: 'media', detail: 'media error' })).toBe('file');
    expect(classifyFault({ kind: 'media', detail: 'fragParsingError' })).toBe('file');
    expect(classifyFault({ kind: 'network', detail: 'Invalid data found when processing input' })).toBe('file');
  });
  it('stalls, timeouts, network errors and 5xx are slowness, never file faults', () => {
    expect(classifyFault({ kind: 'stall' })).toBe('slow');
    expect(classifyFault({ kind: 'network', status: 503 })).toBe('slow');
    expect(classifyFault({ kind: 'network', detail: 'network error, retry 2/3' })).toBe('slow');
    expect(classifyFault({ kind: 'network', detail: 'fragLoadTimeOut' })).toBe('slow');
    expect(classifyFault({ kind: 'media', detail: 'bufferStalledError after timeout' })).toBe('slow');
  });
  it('token, pause, offline, unsupported device, gone upstream say nothing about the file', () => {
    for (const kind of ['auth', 'long-pause', 'offline', 'unsupported', 'gone']) expect(classifyFault({ kind }), kind).toBe('neutral');
    expect(classifyFault({ kind: 'weird' })).toBe('neutral');
  });
  it('the player policy exposes the fault it was given', () => {
    const pol = new RecoveryPolicy('hls');
    pol.decide({ kind: 'media', fatal: true });
    expect(pol.lastFault?.kind).toBe('media');
  });
});

describe('record lifecycle', () => {
  it('a verify pass proves the file (decodeOk, identity, bytes), in whatever mode verify runs in', () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass', size: 1234, mtimeMs: 5 });
    const rec = r.p.record(f.path)!;
    expect(rec).toMatchObject({ status: 'proven', how: 'verify-pass', decodeOk: true, size: 1234, fileId: f.fileId, itemKeys: ['tv:99:1:1'] });
    expect(r.p.isProvenFile(f)).toBe(true);
    expect(r.p.isProvenKey('tv:99:1:1')).toBe(true);
    expect(r.p.isProvenPath(jf(f))).toBe(true);
    expect(r.audit).toContain('proven.record');
  });

  it('a pass that only failed open (timeouts, unreadable) proves nothing', () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass', warnings: ['unverified after 3 tries: stat: EIO'] });
    r.p.onVerified(f, { status: 'pass', warnings: ['1 decode window(s) timed out (3 tries)'] });
    expect(r.p.record(f.path)).toBeUndefined();
  });

  it('a verify fail or malware verdict about the same file ends the proof; about another file it does not', () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.p.onVerified({ ...f, fileId: 999 }, { status: 'fail' });
    expect(r.p.isProvenFile(f)).toBe(true);
    r.p.onVerified(f, { status: 'fail' });
    expect(r.p.record(f.path)!.status).toBe('invalid');
    expect(r.p.isProvenKey('tv:99:1:1')).toBe(false);
  });

  it('five fault-free minutes prove a file; four do not; seeks and pauses add nothing', async () => {
    const f = ep(2);
    const r = rig([f]);
    await play(r, f, 'a', 240);
    expect(r.p.record(f.path)).toBeUndefined();
    await play(r, f, 'b', 300, 'u1', 'jf-b');
    expect(r.p.record(f.path)).toMatchObject({ status: 'proven', how: 'played-ok', itemId: 'jf-b', plays: 1 });
    expect(r.p.rewatchItems('u1')).toEqual(['jf-b']);
    expect(r.p.rewatchItems('someone-else')).toEqual([]);
    // a seek of an hour does not count as playback
    const g = ep(3);
    r.files.push(g);
    r.p.beginPlay({ playSessionId: 'c', userId: 'u1', itemId: 'x', jfPath: jf(g) });
    await r.p.report('c', 0, 'start');
    for (let i = 1; i <= 40; i++) {
      r.clock.t += 10_000;
      await r.p.report('c', i * 3600, 'progress');
    }
    expect(r.p.record(g.path)).toBeUndefined();
  });

  it('a second profile replaying it is remembered (rewatch priority per profile)', async () => {
    const f = ep(2);
    const r = rig([f]);
    await play(r, f, 'a', 300, 'u1', 'jf-1');
    await play(r, f, 'b', 300, 'u2', 'jf-1');
    expect(r.p.record(f.path)!.plays).toBe(2);
    expect(Object.keys(r.p.record(f.path)!.watchers).sort()).toEqual(['u1', 'u2']);
  });

  it('a fault in a play restarts its fault-free clock and withholds the credit', async () => {
    const f = ep(2);
    const r = rig([f]);
    r.p.beginPlay({ playSessionId: 'a', userId: 'u1', itemId: 'i', jfPath: jf(f) });
    await r.p.report('a', 0, 'start');
    for (let s = 10; s <= 200; s += 10) { r.clock.t += 10_000; await r.p.report('a', s, 'progress'); }
    expect(await r.p.fault('a', 'u1', { kind: 'stall' })).toBe('slow');
    for (let s = 210; s <= 400; s += 10) { r.clock.t += 10_000; await r.p.report('a', s, 'progress'); }
    expect(r.p.record(f.path)).toBeUndefined(); // 190 s since the stall: not enough
    for (let s = 410; s <= 520; s += 10) { r.clock.t += 10_000; await r.p.report('a', s, 'progress'); }
    expect(r.p.record(f.path)?.status).toBe('proven');
  });

  it('a re-import (new file id / import time) kills the old record; an arr outage does not', async () => {
    const f = ep(2);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    // the listing lost the sonarr app entirely (outage): nothing is touched, however often it happens
    r.files.splice(0, 1, movie());
    await r.p.fileFor(jf(movie()));
    r.clock.t += 6 * MIN;
    await r.p.fileFor('/media/tv/other/x.mkv');
    r.clock.t += 6 * MIN;
    await r.p.fileFor('/media/tv/other/y.mkv');
    expect(r.p.record(f.path)!.status).toBe('proven');
    // same path, different import
    r.files.splice(0, 1, ep(2, { fileId: 777, importedAt: T0 }));
    r.clock.t += 6 * MIN;
    await r.p.fileFor('/media/tv/other/z.mkv');
    expect(r.p.record(f.path)!.status).toBe('invalid');
    expect(r.p.record(f.path)!.reason).toBe('replaced');
    expect(r.p.isProvenKey('tv:99:1:2')).toBe(false);
  });

  it('survives a restart; a multi-episode file proves every episode', () => {
    const kv = new MemoryProvenKv();
    const f = ep(4, { episodes: [{ season: 1, episode: 4 }, { season: 1, episode: 5 }] });
    const a = rig([f], {}, { kv });
    a.p.onVerified(f, { status: 'pass' });
    const b = rig([f], {}, { kv });
    expect(b.p.isProvenKey('tv:99:1:4') && b.p.isProvenKey('tv:99:1:5')).toBe(true);
  });

  it('PROVEN=off records nothing', () => {
    const f = ep(1);
    const r = rig([f], { mode: 'off' });
    r.p.onVerified(f, { status: 'pass' });
    expect(r.p.records()).toEqual([]);
  });
});

describe('demotion is gated', () => {
  const faulty = async (r: Rig, f: LibFile, sessions: string[], kind = 'media') => {
    for (const sid of sessions) {
      r.p.beginPlay({ playSessionId: sid, userId: 'u1', itemId: 'i', jfPath: jf(f) });
      await r.p.fault(sid, 'u1', { kind, detail: 'media error' });
    }
    await settle();
  };

  it('slow / network / stall faults never demote, however many', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.nntp.verdict = 'dead';
    r.checks.answers = ['bad', 'bad', 'bad', 'bad'];
    for (let i = 0; i < 10; i++) {
      r.p.beginPlay({ playSessionId: `s${i}`, userId: 'u1', itemId: 'i', jfPath: jf(f) });
      await r.p.fault(`s${i}`, 'u1', { kind: i % 2 ? 'stall' : 'network', status: 504 });
    }
    await settle();
    expect(r.demoted).toEqual([]);
    expect(r.nntp.calls + r.checks.n).toBe(0);
    expect(r.p.isProvenFile(f)).toBe(true);
    expect(r.p.counters.slowFaults).toBe(10);
  });

  it('one file fault in one session is only a suspicion: the source stops counting as proven, nothing else happens', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.nntp.verdict = 'dead';
    await faulty(r, f, ['s1']);
    await r.p.fault('s1', 'u1', { kind: 'decode' });
    await settle();
    expect(r.demoted).toEqual([]);
    expect(r.p.record(f.path)!.status).toBe('suspect');
    expect(r.p.isProvenFile(f)).toBe(false);
    expect(r.nntp.calls + r.checks.n).toBe(0);
  });

  it('two fresh sessions with file faults, prober says alive and decode is fine: left as it is', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.nntp.verdict = 'alive';
    r.checks.answers = ['ok'];
    await faulty(r, f, ['s1', 's2']);
    expect(r.demoted).toEqual([]);
    expect(r.p.record(f.path)!.status).toBe('suspect');
    expect(r.audit).toContain('proven.fault.unconfirmed');
    expect(r.p.replacing('tv:99:1:1')).toBe(false);
  });

  it('a decode check that fails once and then passes does not demote (needs two failures in a row)', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.checks.answers = ['bad', 'ok'];
    await faulty(r, f, ['s1', 's2']);
    expect(r.demoted).toEqual([]);
    expect(r.checks.n).toBe(2);
  });

  it('an inconclusive decode check (slow mount) never demotes', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.checks.answers = ['unknown'];
    await faulty(r, f, ['s1', 's2']);
    expect(r.demoted).toEqual([]);
  });

  it('prober verdict dead demotes: specific reason through the healer path, title shows Preparing', async () => {
    const f = movie();
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.nntp.verdict = 'dead';
    await faulty(r, f, ['s1', 's2']);
    expect(r.demoted).toHaveLength(1);
    expect(r.demoted[0].reason).toMatch(/^proven-demote: nntp prober: dead/);
    expect(r.demoted[0].reason).not.toMatch(/timeout|timed out/i); // the blocklist auditor files "timeout" heals as re-verifiable; this one is a hard fact
    expect(r.checks.n).toBe(0);
    expect(r.p.record(f.path)!.status).toBe('demoted');
    expect(r.p.replacing('movie:55')).toBe(true);
    expect(r.changed).toEqual([['movie:55']]);
    expect(r.p.isProvenKey('movie:55')).toBe(false);
    // the replacement arrives (a newer import of the same title): Preparing ends, the old record dies
    r.files.splice(0, 1, movie({ fileId: 10, importedAt: T0 + 20 * MIN, path: '/movies/Heat (1995)/heat.2.mkv' }));
    r.clock.t += 30 * MIN;
    await r.p.fileFor('/media/movies/other.mkv');
    expect(r.p.replacing('movie:55')).toBe(false);
  });

  it('no prober configured: two failed decode checks in a row demote', async () => {
    const f = ep(1);
    const r = rig([f], {}, { nntpVerdict: undefined });
    r.p.onVerified(f, { status: 'pass' });
    r.checks.answers = ['bad', 'bad'];
    await faulty(r, f, ['s1', 's2']);
    expect(r.demoted[0].reason).toMatch(/decode check failed twice/);
    expect(r.p.replacing('tv:99:1:1')).toBe(true);
  });

  it('the same session reporting twice is one session', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.nntp.verdict = 'dead';
    r.p.beginPlay({ playSessionId: 's1', userId: 'u1', itemId: 'i', jfPath: jf(f) });
    for (let i = 0; i < 5; i++) await r.p.fault('s1', 'u1', { kind: 'media' });
    await settle();
    expect(r.demoted).toEqual([]);
  });

  it('another profile cannot report faults into a session that is not theirs', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.beginPlay({ playSessionId: 's1', userId: 'u1', itemId: 'i', jfPath: jf(f) });
    expect(await r.p.fault('s1', 'intruder', { kind: 'media' })).toBeUndefined();
    expect(await r.p.fault('unknown', 'u1', { kind: 'media' })).toBeUndefined();
  });

  it('dry mode audits what it would do and changes nothing; off ignores', async () => {
    for (const demote of ['dry', 'off'] as const) {
      const f = ep(1);
      const r = rig([f], { demote });
      r.p.onVerified(f, { status: 'pass' });
      r.nntp.verdict = 'dead';
      await faulty(r, f, ['s1', 's2']);
      expect(r.demoted).toEqual([]);
      expect(r.p.record(f.path)!.status).toBe('suspect');
      expect(r.p.replacing('tv:99:1:1')).toBe(false);
      expect(r.audit.includes('proven.demote.dry')).toBe(demote === 'dry');
    }
  });

  it('a suspect file that then plays five clean minutes is proven again', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    await faulty(r, f, ['s1']);
    expect(r.p.record(f.path)!.status).toBe('suspect');
    await play(r, f, 'good', 300);
    expect(r.p.record(f.path)).toMatchObject({ status: 'proven', faults: [] });
  });

  it('a demoted file stays demoted, a clean play does not resurrect it', async () => {
    const f = ep(1);
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    r.nntp.verdict = 'dead';
    await faulty(r, f, ['s1', 's2']);
    expect(r.p.record(f.path)!.status).toBe('demoted');
    await play(r, f, 'later', 300);
    expect(r.p.record(f.path)!.status).toBe('demoted');
    r.p.onVerified(f, { status: 'pass' });
    expect(r.p.record(f.path)!.status).toBe('demoted');
  });
});

describe('periodic re-verify scheduler', () => {
  const proven = (n: number, files: LibFile[]) => {
    const r = rig(files, { reverifyPerDay: 3, reverifyAgeMs: 14 * DAY });
    for (const f of files.slice(0, n)) r.p.onVerified(f, { status: 'pass' });
    return r;
  };

  it('nothing is due until a proven file is older than the age; then oldest first, one at a time', async () => {
    const fs = [ep(1), ep(2)];
    const r = proven(2, fs);
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'nothing-due' });
    r.clock.t += 15 * DAY;
    expect(await r.p.reverifyTick()).toMatchObject({ ran: true, result: 'ok' });
    expect(r.checks.n).toBe(1);
    expect(r.p.record(fs[0].path)!.checkedAt).toBe(r.clock.t);
    expect(await r.p.reverifyTick()).toMatchObject({ ran: true });
    expect(r.checks.n).toBe(2);
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'nothing-due' });
  });

  it('never while anyone is streaming', async () => {
    const r = proven(1, [ep(1)]);
    r.clock.t += 15 * DAY;
    r.streaming.on = true;
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'streaming' });
    expect(r.checks.n).toBe(0);
    r.streaming.on = false;
    expect((await r.p.reverifyTick()).ran).toBe(true);
  });

  it('at most N per rolling day, and the cap survives a restart', async () => {
    const kv = new MemoryProvenKv();
    const fs = [1, 2, 3, 4, 5].map((n) => ep(n));
    const r = rig(fs, { reverifyPerDay: 3, reverifyAgeMs: DAY }, { kv });
    for (const f of fs) r.p.onVerified(f, { status: 'pass' });
    r.clock.t += 2 * DAY;
    for (let i = 0; i < 3; i++) expect((await r.p.reverifyTick()).ran).toBe(true);
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'daily-cap' });
    expect(r.checks.n).toBe(3);
    // a restart does not reset the allowance
    const again = new ProvenStore({ ...provenConfigFromEnv({}), reverifyPerDay: 3, reverifyAgeMs: DAY }, { kv, listFiles: async () => fs, decodeCheck: async () => 'ok', demote: async () => undefined, streaming: () => false, now: () => r.clock.t });
    expect(await again.reverifyTick()).toMatchObject({ ran: false, skipped: 'daily-cap' });
    // a day later the allowance is back (their checkedAt is fresh, so the other two are what is due)
    r.clock.t += 2 * DAY;
    expect((await r.p.reverifyTick()).ran).toBe(true);
  });

  it('an inconclusive check (slow mount) is retried later, not counted as bad', async () => {
    const r = proven(1, [ep(1)]);
    r.clock.t += 15 * DAY;
    r.checks.answers = ['unknown'];
    expect(await r.p.reverifyTick()).toMatchObject({ ran: true, result: 'unknown' });
    expect(r.p.isProvenFile(ep(1))).toBe(true);
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'nothing-due' });
    r.clock.t += 7 * 3_600_000;
    expect((await r.p.reverifyTick()).ran).toBe(true);
  });

  it('a file that went bad (takedown) is demoted through the same gate before anyone plays it', async () => {
    const f = ep(1);
    const r = proven(1, [f]);
    r.clock.t += 15 * DAY;
    r.nntp.verdict = 'dead';
    r.checks.answers = ['bad'];
    expect(await r.p.reverifyTick()).toMatchObject({ ran: true, result: 'bad:demoted' });
    expect(r.demoted[0].reason).toMatch(/nntp prober: dead \(periodic re-verify failed\)/);
    expect(r.p.replacing('tv:99:1:1')).toBe(true);
  });

  it('a bad first check that the gate cannot confirm goes back to proven (looked at again in a day)', async () => {
    const f = ep(1);
    const r = proven(1, [f]);
    r.clock.t += 15 * DAY;
    r.nntp.verdict = 'alive';
    r.checks.answers = ['bad', 'ok'];
    expect(await r.p.reverifyTick()).toMatchObject({ ran: true, result: 'bad:unconfirmed' });
    expect(r.demoted).toEqual([]);
    expect(r.p.record(f.path)!.status).toBe('proven');
  });

  it('PROVEN_REVERIFY=off does nothing', async () => {
    const f = ep(1);
    const r = rig([f], { reverify: 'off' });
    r.p.onVerified(f, { status: 'pass' });
    r.clock.t += 30 * DAY;
    expect(await r.p.reverifyTick()).toMatchObject({ ran: false, skipped: 'off' });
  });
});

describe('Healer.grabbedEntry (what the prober is asked about)', () => {
  const cfg: HealerConfig = { mode: 'on', intervalMin: 30, recentDays: 14, olderPerSweep: 2, confirmSec: 0, probeBytes: 1024, probeTimeoutMs: 1000, roots: ['/r'], pathMap: [], degradedMode: 'on' };
  const mkHealer = (fetchImpl: typeof fetch) => new Healer(cfg, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://s', apiKey: 'k' } }, { name: 'radarr', kind: 'radarr', e: { url: 'http://r', apiKey: 'k' } }], fetchImpl });
  it('episode: the grab of THIS episode only; movie: the newest grab of THIS movie only', async () => {
    const fetchImpl = (async (url: string) => {
      const u = new URL(url);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/history') return j({ records: [{ id: 3, eventType: 'grabbed', episodeId: 999, sourceTitle: 'Other.S01E09' }, { id: 4, eventType: 'grabbed', episodeId: 701, sourceTitle: 'Avatar.S01E01.1080p' }] });
      if (u.pathname === '/api/v3/history/movie') return j([{ id: 8, eventType: 'grabbed', movieId: 5, sourceTitle: 'Heat.1995.old' }, { id: 12, eventType: 'grabbed', movieId: 5, sourceTitle: 'Heat.1995.2160p' }, { id: 13, eventType: 'grabbed', movieId: 6, sourceTitle: 'Not.Heat' }]);
      return j({});
    }) as unknown as typeof fetch;
    const h = mkHealer(fetchImpl);
    expect(await h.grabbedEntry(ep(1))).toMatchObject({ id: 4, sourceTitle: 'Avatar.S01E01.1080p', seriesId: 1, episodeIds: [701] });
    expect(await h.grabbedEntry(movie())).toMatchObject({ id: 12, sourceTitle: 'Heat.1995.2160p', movieId: 5 });
    expect(await h.grabbedEntry(ep(1, { app: 'nope' }))).toBeNull();
  });
});

describe('head store: proven sources get priority', () => {
  const advisor = (): CacheAdvisor => ({ name: 'fake', willneed: async () => undefined, dontneed: async () => true });
  const file = () => {
    const f = join(mkdtempSync(join(tmpdir(), 'evsiu-remote-')), 'film.mkv');
    writeFileSync(f, Buffer.alloc(1 << 20, 7));
    return f;
  };
  const cand = (path: string, o: Partial<HeadCandidate> = {}): HeadCandidate => ({ path, sizeBytes: 1 << 20, durationSec: 60, avgMbps: 0.25, peakMbps: 0.25, reason: 'rewatch', container: 'mkv', ...o });
  it('a proven candidate outranks an unproven one of the same reason; a rewatch outranks a My List pick', async () => {
    const a = file();
    const b = file();
    const c = file();
    const h = new HeadStore({ dir: mkdtempSync(join(tmpdir(), 'evsiu-heads-')), maxBytes: 1e9, headSec: 45, tailBytes: 1 << 18 }, { localPath: async (p) => p, advisor: advisor() });
    await h.consider([cand(a, { proven: true }), cand(b), cand(c, { reason: 'mylist' })]);
    const score = (p: string) => h.list().find((e) => e.path === p)!.score;
    expect(score(a)).toBeCloseTo(score(b) * 1.5, 5);
    expect(score(b)).toBeGreaterThan(score(c));
  });
});

describe('proven key fast path vs the current library listing', () => {
  it('a record only counts for a title while its file is still the one the library lists', async () => {
    const f = movie();
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(true);
    // wipe + re-import: same title, new file id / import time, the listing is cached
    r.files.splice(0, 1, movie({ fileId: 77, importedAt: T0 + MIN }));
    r.clock.t += 6 * MIN; // past the listing cache: the new listing reconciles and kills the stale record
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(false);
    expect(r.p.record(f.path)!.status).toBe('invalid');
  });
  it('an unverified new file does not match a stale record even inside the listing cache', async () => {
    const f = movie();
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    await r.p.isProvenKeyCurrent('movie:55');
    r.files.splice(0, 1, movie({ fileId: 77, importedAt: T0 + MIN, path: '/movies/Heat (1995)/heat.new.mkv' }));
    r.clock.t += 6 * MIN;
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(false);
  });
  it('fails closed when the listing throws', async () => {
    const f = movie();
    let boom = false;
    const r = rig([f], {}, { listFiles: async () => { if (boom) throw new Error('down'); return [f]; } });
    r.p.onVerified(f, { status: 'pass' });
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(true);
    boom = true;
    r.clock.t += 6 * MIN;
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(false);
  });
});

describe('reconcile with an empty listing', () => {
  it('records die only after three empty listings in a row (an arr outage looks the same)', async () => {
    const f = movie();
    const r = rig([f]);
    r.p.onVerified(f, { status: 'pass' });
    await r.p.isProvenKeyCurrent('movie:55');
    r.files.length = 0;
    for (let i = 0; i < 2; i++) {
      r.clock.t += 6 * MIN;
      await r.p.isProvenKeyCurrent('movie:55');
      expect(r.p.record(f.path)!.status).toBe('proven');
    }
    r.clock.t += 6 * MIN;
    expect(await r.p.isProvenKeyCurrent('movie:55')).toBe(false);
    expect(r.p.record(f.path)!.status).toBe('invalid');
  });
});

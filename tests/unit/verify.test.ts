import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LibFile } from '../../server/src/pipeline/healer';
import { CORRUPTION, MemoryVerifyStore, Verifier, checkInfo, checkName, defaultRunner, parseFfprobe, pathTail, sniffContainer, verifyConfigFromEnv, windowStarts, type VerifyConfig } from '../../server/src/pipeline/verify';
import { FakeFs } from './pipeline-fakes';

const T0 = Date.parse('2026-11-02T08:00:00Z');
const MIN = 60_000;
const cfgOf = (o: Partial<VerifyConfig> = {}): VerifyConfig => ({ ...verifyConfigFromEnv({ VERIFY_MODE: 'on' }), minAgeSec: 0, ...o });
const lib = (path: string, o: Partial<LibFile> = {}): LibFile => ({ app: 'sonarr', kind: 'sonarr', parentId: 1, tmdbId: 99, title: 'Avatar', fileId: 1, path, importedAt: T0, episodeIds: [11], label: 'Avatar S01E11', runtimeMin: 22, episodes: [{ season: 1, episode: 11 }], ...o });

describe('config', () => {
  it('defaults: dry, 5 min, one worker, nice, 3 windows of 6 s', () => {
    const c = verifyConfigFromEnv({});
    expect([c.mode, c.intervalMin, c.concurrency, c.nice, c.windows, c.windowSec, c.graceMin, c.runtimeTolerance]).toEqual(['dry', 5, 1, true, 3, 6, 15, 0.55]);
    const d = verifyConfigFromEnv({ VERIFY_MODE: 'on', VERIFY_CONCURRENCY: '9', VERIFY_NICE: 'off', VERIFY_WINDOWS: '2' });
    expect([d.mode, d.concurrency, d.nice, d.windows]).toEqual(['on', 2, false, 2]);
    expect(verifyConfigFromEnv({ VERIFY_MODE: 'off' }).mode).toBe('off');
    expect(verifyConfigFromEnv({ VERIFY_MODE: 'garbage' }).mode).toBe('dry');
  });
});

describe('names', () => {
  it('video extensions pass; everything else, and disguised ones, do not', () => {
    for (const ok of ['/m/A.mkv', '/m/A.MP4', '/m/a.m4v', '/m/a.mov', '/m/a.webm', '/m/a.avi', '/m/a.ts', '/m/a.m2ts', '/m/Show.S01E01.x265.mkv']) expect(checkName(ok).ok).toBe(true);
    for (const bad of ['/m/a.exe', '/m/a.scr', '/m/a.bat', '/m/a.cmd', '/m/a.lnk', '/m/a.com', '/m/a.js', '/m/a.vbs', '/m/a.ps1', '/m/a.msi', '/m/a.jar', '/m/a.iso', '/m/a.rar', '/m/a.nfo', '/m/noext', '/m/Movie.exe.mkv', '/m/Movie.scr.mp4', '/m/Movie.mkv.exe']) expect(checkName(bad).ok, bad).toBe(false);
  });
});

describe('signatures', () => {
  const pad = (...b: number[]) => Buffer.concat([Buffer.from(b), Buffer.alloc(1024, 0x41)]);
  it('recognises the video containers', () => {
    expect(sniffContainer(pad(0x1a, 0x45, 0xdf, 0xa3)).kind).toBe('matroska');
    expect(sniffContainer(Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(100)])).kind).toBe('mp4');
    expect(sniffContainer(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI LIST'), Buffer.alloc(100)])).kind).toBe('avi');
    const ts = Buffer.alloc(1024); ts[0] = ts[188] = ts[376] = ts[564] = 0x47;
    expect(sniffContainer(ts).kind).toBe('mpegts');
    const m2 = Buffer.alloc(1024); m2[4] = m2[196] = m2[388] = 0x47;
    expect(sniffContainer(m2).kind).toBe('m2ts');
  });
  it('flags executables, archives, scripts and text as suspect; zero and unknown heads are failures, not malware', () => {
    for (const [name, head] of [['pe', pad(0x4d, 0x5a, 0x90)], ['elf', pad(0x7f, 0x45, 0x4c, 0x46)], ['script', Buffer.from('#!/bin/sh\nrm -rf ~\n'.padEnd(64))], ['archive', pad(0x50, 0x4b, 0x03, 0x04)], ['archive', Buffer.from('Rar!\x1a\x07\x00' + 'x'.repeat(100), 'latin1')], ['lnk', pad(0x4c, 0, 0, 0, 1, 0x14, 2, 0)], ['text', Buffer.from('<html><script>alert(1)</script></html>'.padEnd(64))], ['ole', pad(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)]] as const) {
      const s = sniffContainer(head as Buffer);
      expect(s.kind, name).toBe(name);
      expect(s.suspect, name).toBe(true);
    }
    expect(sniffContainer(Buffer.alloc(1024))).toEqual({ kind: 'zero', suspect: false });
    expect(sniffContainer(Buffer.from([0x99, 0x98, 0x97, 0x96, 0x95, 0x94, 0x93, 0x92, 0x91]))).toEqual({ kind: 'unknown', suspect: false });
  });
});

describe('ffprobe verdicts', () => {
  const info = (o: Record<string, unknown> = {}) => ({ formatName: 'matroska', durationSec: 22 * 60, bitRate: 2_000_000, video: { codec: 'hevc', width: 1920, height: 1080 }, videoStreams: 1, audioStreams: 1, ...o }) as Parameters<typeof checkInfo>[0];
  const size = (2_000_000 * 22 * 60) / 8;
  const rule = { expectedMin: 22, tolerance: 0.1 };
  it('a healthy 22-minute episode passes', () => expect(checkInfo(info(), size, rule, { minKbps: 150 })).toEqual({ ok: true, warnings: [] }));
  it('rejects: no video, unknown codec, silly resolution, truncated, stub, wrong runtime', () => {
    expect(checkInfo(info({ video: undefined }), size, rule, { minKbps: 150 })).toMatchObject({ ok: false, reason: 'no video stream' });
    expect(checkInfo(info({ video: { codec: 'bogus', width: 1920, height: 1080 } }), size, rule, { minKbps: 150 })).toMatchObject({ ok: false });
    expect(checkInfo(info({ video: { codec: 'h264', width: 32, height: 32 } }), size, rule, { minKbps: 150 })).toMatchObject({ ok: false });
    expect(checkInfo(info(), size / 4, rule, { minKbps: 150 })).toMatchObject({ ok: false, reason: expect.stringContaining('truncated') });
    expect(checkInfo(info({ durationSec: 90, bitRate: undefined }), 100_000, rule, { minKbps: 150 })).toMatchObject({ ok: false });
    expect(checkInfo(info({ durationSec: 12 * 60 }), size * 0.55, { expectedMin: 22, tolerance: 0.1 }, { minKbps: 150 })).toMatchObject({ ok: false, reason: expect.stringContaining('runtime') });
  });
  it('runtime within 10 % passes, no expected runtime is only a warning', () => {
    expect(checkInfo(info({ durationSec: 20 * 60 }), size, rule, { minKbps: 150 }).ok).toBe(true);
    expect(checkInfo(info(), size, { tolerance: 0.1 }, { minKbps: 150 })).toEqual({ ok: true, warnings: ['no expected runtime'] });
  });
  it('a longer or a somewhat shorter cut of a film passes; a part of it does not', () => {
    const film = { expectedMin: 120, tolerance: verifyConfigFromEnv({}).runtimeTolerance };
    const run = (min: number) => checkInfo(info({ durationSec: min * 60, bitRate: 4_000_000 }), (4_000_000 * min * 60) / 8, film, { minKbps: 150 });
    for (const min of [120, 150, 250, 96, 60]) expect(run(min), `${min} min`).toEqual({ ok: true, warnings: [] });
    expect(run(50)).toMatchObject({ ok: false, reason: 'runtime 50 min vs expected 120 min (58% too short)' });
  });
  it('parses ffprobe JSON and skips cover art', () => {
    const p = parseFfprobe(JSON.stringify({ format: { format_name: 'matroska,webm', duration: '1362.5', bit_rate: '2000000' }, streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 600, disposition: { attached_pic: 1 } }, { codec_type: 'video', codec_name: 'hevc', width: 1920, height: 800 }, { codec_type: 'audio', codec_name: 'eac3' }] }));
    expect(p).toMatchObject({ durationSec: 1362.5, video: { codec: 'hevc', width: 1920 }, videoStreams: 1, audioStreams: 1 });
    expect(parseFfprobe('not json')).toBeNull();
  });
  it('picks three windows: ~10 s, the middle, near the end; short clips get one', () => {
    expect(windowStarts(1362, 3, 6)).toEqual([10, 678, 1341]);
    expect(windowStarts(10, 3, 6)).toEqual([0]);
  });
  it('the corruption pattern knows what a zero-filled hole looks like (measured today)', () => {
    expect(CORRUPTION.test('[matroska,webm @ 0x55] 0x00 at pos 3279719 invalid as first byte of an EBML number')).toBe(true);
    expect(CORRUPTION.test('[h264 @ 0x1] missing reference picture')).toBe(true);
    expect(CORRUPTION.test('Application provided invalid, non monotonically increasing dts to muxer')).toBe(false);
  });
});

describe('Verifier', () => {
  function mk(over: Partial<VerifyConfig> = {}, files: LibFile[] = []) {
    let now = T0 + 30 * MIN;
    const fs = new FakeFs();
    const healed: string[] = [];
    const audits: { action: string; detail?: Record<string, unknown> }[] = [];
    const changed: string[][] = [];
    const store = new MemoryVerifyStore();
    const mkV = () => new Verifier(cfgOf(over), {
      listFiles: async () => files, runner: fs.runner, store, now: () => now,
      heal: async (f, why) => { healed.push(`${f.path}|${why}`); files = files.filter((x) => x.path !== f.path); },
      audit: { add: (e) => audits.push(e) }, onChange: (k) => changed.push(k),
    });
    return { v: mkV(), mkV, fs, healed, audits, changed, store, setNow: (t: number) => (now = t), setFiles: (f: LibFile[]) => (files = f) };
  }
  const good = { kind: 'healthy' as const, size: 335_000_000, runtime: 22 };

  it('a healthy file passes: ffprobe once, three decode windows, cached afterwards', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({}, [f]);
    m.fs.files.set(f.path, good);
    const r = await m.v.sweep();
    expect(r.pass).toBe(1);
    expect(m.fs.probes).toHaveLength(1);
    expect(m.fs.decodes).toHaveLength(3);
    expect(m.v.record(f.path)?.status).toBe('pass');
    await m.v.sweep();
    expect(m.fs.probes).toHaveLength(1); // verdict cached
    expect(m.v.allows(f.path)).toBe(true);
  });

  it('a degraded file fails on the decode window, is confirmed once more, then healed with reason verify:… and audited', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({}, [f]);
    m.fs.files.set(f.path, { ...good, kind: 'degraded' });
    const r = await m.v.sweep();
    expect(r.fail).toBe(1);
    expect(m.fs.decodes.filter((d) => d.includes('@657')).length).toBe(2); // looked at twice before the verdict
    expect(m.healed).toHaveLength(1);
    expect(m.healed[0]).toMatch(/^\/tv\/a\/e11.mkv\|verify:decode error at 657s/);
    expect(m.audits.map((a) => a.action)).toEqual(['verify.fail']);
    expect(m.v.allows(f.path)).toBe(false);
  });

  it('an executable named .mkv, a .exe and a double extension are malware-suspect: healed (blocklist + delete) and audited', async () => {
    const files = [lib('/tv/a/e1.mkv', { fileId: 1 }), lib('/tv/a/e2.exe', { fileId: 2 }), lib('/tv/a/e3.exe.mkv', { fileId: 3 })];
    const m = mk({ maxHealsPerSweep: 5 }, files);
    m.fs.files.set(files[0].path, { ...good, kind: 'exe' });
    m.fs.files.set(files[1].path, good);
    m.fs.files.set(files[2].path, good);
    const r = await m.v.sweep();
    expect(r.malware).toBe(3);
    expect(m.audits.filter((a) => a.action === 'verify.malware-suspect')).toHaveLength(3);
    expect(m.healed).toHaveLength(3);
    expect(m.fs.probes).toHaveLength(0); // never even handed to ffprobe
  });

  it('transient trouble is not corruption: slow decode windows stay inconclusive, then pass with a warning, never healed', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({}, [f]);
    m.fs.files.set(f.path, { ...good, kind: 'slow' });
    expect((await m.v.sweep()).inconclusive).toBe(1);
    expect(m.v.record(f.path)?.status).toBe('inconclusive');
    expect(m.v.allows(f.path)).toBe(true); // young
    m.setNow(T0 + 40 * MIN);
    await m.v.sweep();
    m.setNow(T0 + 50 * MIN);
    await m.v.sweep();
    expect(m.v.record(f.path)).toMatchObject({ status: 'pass' });
    expect(m.v.record(f.path)?.warnings?.[0]).toContain('unverified after 3 tries');
    expect(m.healed).toHaveLength(0);
  });

  it('dry mode records and audits what it would do, gates nothing, heals nothing', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({ mode: 'dry' }, [f]);
    m.fs.files.set(f.path, { ...good, kind: 'degraded' });
    await m.v.sweep();
    expect(m.healed).toHaveLength(0);
    expect(m.audits.map((a) => a.action)).toEqual(['verify.fail.dry']);
    expect(m.v.allows(f.path)).toBe(true);
    expect(m.v.blockedTails().size).toBe(0);
    expect(m.v.summary().dry).toBe(1);
  });

  it('off does nothing at all; and switching dry -> on heals what dry only reported', async () => {
    const f = lib('/tv/a/e11.mkv');
    const off = mk({ mode: 'off' }, [f]);
    expect((await off.v.sweep()).skipped).toBe('off');
    expect(off.fs.probes).toHaveLength(0);
    const m = mk({ mode: 'dry' }, [f]);
    m.fs.files.set(f.path, { ...good, kind: 'degraded' });
    await m.v.sweep();
    const on = new Verifier(cfgOf({ mode: 'on' }), { listFiles: async () => [f], runner: m.fs.runner, store: m.store, now: () => T0 + 31 * MIN, heal: async (x, why) => void m.healed.push(`${x.path}|${why}`) });
    await on.sweep();
    expect(m.healed).toHaveLength(1);
  });

  it('the gate: pass is available; unverified is available only while young; flagged never; pre-existing files stay allowed', async () => {
    const young = lib('/tv/a/young.mkv', { fileId: 1, importedAt: T0 + 29 * MIN });
    const stuck = lib('/tv/a/stuck.mkv', { fileId: 2, importedAt: T0 + 1 * MIN });
    const m = mk({ intervalMin: 5 }, []);
    // a file from before the verifier's first run (baseline = T0 + 30 min)
    const legacy = lib('/tv/a/legacy.mkv', { fileId: 3, importedAt: T0 - 10 * 86_400_000 });
    m.setFiles([young, stuck, legacy]);
    m.fs.files.set(young.path, { ...good, kind: 'slow' });
    m.fs.files.set(stuck.path, { ...good, kind: 'slow' });
    m.fs.files.set(legacy.path, { ...good, kind: 'slow' });
    await m.v.sweep(); // all three inconclusive (slow)
    expect(m.v.allows(young.path)).toBe(true);
    // stuck was imported before the baseline too -> allowed; build a post-baseline stuck one
    const late = lib('/tv/a/late.mkv', { fileId: 4, importedAt: T0 + 31 * MIN });
    m.setNow(T0 + 31 * MIN + 1000);
    m.setFiles([late]);
    m.fs.files.set(late.path, { ...good, kind: 'slow' });
    await m.v.sweep();
    expect(m.v.allows(late.path)).toBe(true); // 1 s old
    m.setNow(T0 + 31 * MIN + 16 * MIN);
    // still inconclusive after the grace period: hidden until the verifier says pass
    expect(m.v.allows(late.path)).toBe(false);
    expect(m.v.blockedTails().has(pathTail(late.path))).toBe(true);
    expect(m.v.blockedEpisodes(99).has('1:11')).toBe(true);
    expect(m.v.allows('/never/listed.mkv')).toBe(true);
    // the same name re-imported later is a new file: the old verdict does not apply
    const again = { ...late, importedAt: T0 + 50 * MIN };
    m.setNow(T0 + 50 * MIN + 1000);
    m.setFiles([again]);
    m.fs.files.set(again.path, good);
    await m.v.sweep();
    expect(m.v.record(again.path)).toMatchObject({ status: 'pass', importedAt: T0 + 50 * MIN });
    expect(m.v.allows(again.path)).toBe(true);
  });

  it('an outage (most of a batch fails) heals nobody', async () => {
    const files = Array.from({ length: 5 }, (_, i) => lib(`/tv/a/e${i}.mkv`, { fileId: i, importedAt: T0 + i * MIN }));
    const m = mk({ maxPerSweep: 5 }, files);
    for (const f of files) m.fs.files.set(f.path, { ...good, kind: 'zero' });
    const r = await m.v.sweep();
    expect(r.outage).toBe(true);
    expect(m.healed).toHaveLength(0);
    expect(m.v.records()).toHaveLength(0); // looked at again next time
  });

  it('newest import first, at most maxPerSweep per sweep, at most maxHealsPerSweep heals', async () => {
    const files = Array.from({ length: 6 }, (_, i) => lib(`/tv/a/e${i}.mkv`, { fileId: i, importedAt: T0 + i * MIN }));
    const m = mk({ maxPerSweep: 4, maxHealsPerSweep: 2 }, files);
    for (const f of files) m.fs.files.set(f.path, { ...good, kind: f.fileId >= 2 ? 'exe' : 'healthy' });
    await m.v.sweep();
    expect(m.v.records().map((r) => r.path).sort()).toEqual(['/tv/a/e2.mkv', '/tv/a/e3.mkv', '/tv/a/e4.mkv', '/tv/a/e5.mkv']);
    expect(m.healed).toHaveLength(2);
    expect(m.healed[0]).toContain('e5'); // newest first
    expect(m.v.allows('/tv/a/e2.mkv')).toBe(false); // flagged even though not healed yet
  });

  it('when the heal itself fails the flagged file stays hidden (the gate does not depend on the delete) and is retried next sweep', async () => {
    const f = lib('/tv/a/e11.mkv');
    let fail = true;
    const fs = new FakeFs();
    fs.files.set(f.path, { ...good, kind: 'degraded' });
    const audits: { action: string; ok?: boolean }[] = [];
    const v = new Verifier(cfgOf(), { listFiles: async () => [f], runner: fs.runner, store: new MemoryVerifyStore(), now: () => T0 + 30 * MIN, heal: async () => { if (fail) throw new Error('arr down'); }, audit: { add: (e) => audits.push(e) } });
    await v.sweep();
    expect(v.record(f.path)).toMatchObject({ status: 'fail', action: 'error' });
    expect(v.allows(f.path)).toBe(false);
    fail = false;
    await v.sweep();
    expect(v.record(f.path)?.action).toBe('healed');
    expect(audits.map((a) => [a.action, a.ok])).toEqual([['verify.fail', false], ['verify.fail', true]]);
  });

  it('reports a change to the library index only when a verdict changed', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({}, [f]);
    m.fs.files.set(f.path, good);
    await m.v.sweep();
    expect(m.changed).toEqual([['tv:99']]);
  });

  it('verdicts survive a restart (store), and the baseline is kept', async () => {
    const f = lib('/tv/a/e11.mkv');
    const m = mk({}, [f]);
    m.fs.files.set(f.path, good);
    await m.v.sweep();
    const v2 = m.mkV();
    expect(v2.record(f.path)?.status).toBe('pass');
    await v2.sweep();
    expect(m.fs.probes).toHaveLength(1);
  });
});

// the real ffmpeg / ffprobe, when installed: proves the runner against an actual healthy file and one with a zero-filled hole
const have = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!have)('defaultRunner with the real ffmpeg', () => {
  it('passes a healthy mkv; fails a copy with a zero-filled hole in the middle; flags a text file named .mkv', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'verify-'));
    const good = join(dir, 'good.mkv');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '40', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '600k', '-g', '48', '-c:a', 'aac', good]);
    const buf = Buffer.from(readFileSync(good));
    const holey = join(dir, 'holey.mkv');
    const mid = Math.floor(buf.length / 2);
    Buffer.alloc(30_000).copy(buf, mid - 15_000);
    writeFileSync(holey, buf);
    const fake = join(dir, 'fake.mkv');
    writeFileSync(fake, '#!/bin/sh\necho hi\n'.repeat(200));
    const cfg = cfgOf({ nice: true, windowSec: 6, minKbps: 100, probeTimeoutMs: 20_000, windowTimeoutMs: 30_000 });
    const mk = (p: string) => lib(p, { runtimeMin: 40 / 60 });
    const run = async (p: string) => {
      const v = new Verifier(cfg, { listFiles: async () => [], heal: async () => undefined, runner: defaultRunner(cfg), now: () => Date.now() });
      return v.verifyFile(mk(p));
    };
    const a = await run(good);
    // (runtime tolerance: the file is 40 s, the "arr" says 0.67 min = 40 s)
    expect(a.status, a.reason).toBe('pass');
    const b = await run(holey);
    expect(b.status).toBe('fail');
    expect(b.reason).toMatch(/decode error|ffprobe/);
    const c = await run(fake);
    expect(c.status).toBe('malware');
  }, 60_000);
});

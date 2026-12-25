// The playback storage plan (shared/storage-plan.ts): what each machine is recommended, the estimates the Settings page
// and the installer show, the .env lines it becomes, the installer's CLI (deploy/home/plan.mjs, run by Node as the
// installer runs it) and the server's view / hand-off to the updater (server/src/setup/storage.ts).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clampPlan, estimate, planEnv, planFromEnv, pinsFromEnv, recommend, type Machine } from '../../shared/storage-plan';
import { measureLine, queueStorage, storageView } from '../../server/src/setup/storage';

const edison: Machine = { freeGb: 675, ramGb: 72, lineMbps: 350, connections: 100, pins: true };

describe('recommend', () => {
  it("reproduces the plan Edison chose for his own server (13 Dec 2026)", () => {
    expect(recommend(edison)).toEqual({ openingsGb: 40, recentGb: 50, streamGb: 60, parts: 8, keepDays: 30 });
  });
  it('scales with the disk, inside 30-300 GB', () => {
    const small = recommend({ ...edison, freeGb: 60 });
    expect(small.openingsGb + small.recentGb + small.streamGb).toBe(30);
    const big = recommend({ ...edison, freeGb: 8000 });
    expect(big.openingsGb + big.recentGb + big.streamGb).toBe(300);
  });
  it('fewer parallel parts on little memory, few Usenet connections or a slow line', () => {
    expect(recommend({ ...edison, ramGb: 6 }).parts).toBe(2);
    expect(recommend({ ...edison, ramGb: 10 }).parts).toBe(4);
    expect(recommend({ ...edison, connections: 10 }).parts).toBe(4);
    expect(recommend({ ...edison, lineMbps: 50 }).parts).toBe(4);
    expect(recommend({ ...edison, lineMbps: undefined }).parts).toBe(8);
  });
});

describe('estimate', () => {
  it('matches the measured times for the chosen plan', () => {
    const e = estimate(recommend(edison), edison);
    expect(e).toMatchObject({ diskGb: 150, openings: 39, start: 4.2, reopen: 2.2, resume: 2.5, jump: [2, 4] });
    expect(e.notes).toEqual([]);
  });
  it('more parts start cold titles faster; no openings make re-opening cold', () => {
    const p = recommend(edison);
    expect(estimate({ ...p, parts: 2 }, edison).start).toBeGreaterThan(estimate(p, edison).start);
    expect(estimate({ ...p, openingsGb: 0 }, edison).reopen).toBe(estimate(p, edison).start);
  });
  it('without pins a resume is cold, but openings are smaller so more titles fit', () => {
    const m = { ...edison, pins: false };
    const e = estimate(recommend(m), m);
    expect(e.resume).toBeGreaterThan(2.5);
    expect(e.openings).toBeGreaterThan(100);
  });
  it('warns when the plan does not fit', () => {
    const m = { ...edison, freeGb: 100, ramGb: 8, connections: 10 };
    const e = estimate({ openingsGb: 100, recentGb: 0, streamGb: 50, parts: 16, keepDays: 30 }, m);
    expect(e.notes).toHaveLength(3);
  });
});

describe('env', () => {
  it('pins go into AltMount; without them the app keeps the openings', () => {
    const p = recommend(edison);
    expect(planEnv(p, { pins: true })).toMatchObject({ ALTMOUNT_SEGCACHE_GB: '90', ALTMOUNT_PIN_GB: '40', VFS_CACHE_MAX_GB: '60', RCLONE_STREAMS: '8', RCLONE_MEM_LIMIT: '4g' });
    expect(planEnv(p, { pins: false })).toMatchObject({ ALTMOUNT_SEGCACHE_GB: '50', ALTMOUNT_PIN_GB: '0', HEADSTORE_GB: '40' });
  });
  it('round trip, and values are kept inside their limits', () => {
    const p = recommend(edison);
    expect(planFromEnv(planEnv(p, { pins: true }))).toEqual(p);
    expect(planFromEnv({})).toBeUndefined();
    expect(clampPlan({ parts: 99, streamGb: -5, openingsGb: 'x' }, p)).toMatchObject({ parts: 16, streamGb: 10, openingsGb: 40 });
  });
  it('pins are on for an evsiu AltMount build only', () => {
    expect(pinsFromEnv({ ALTMOUNT_IMAGE: 'ghcr.io/javi11/altmount', ALTMOUNT_TAG: 'v0.3.2' })).toBe(false);
    expect(pinsFromEnv({ ALTMOUNT_TAG: 'v0.4.0-evsiu.11' })).toBe(true);
  });
});

describe('installer CLI (deploy/home/plan.mjs)', () => {
  const cli = resolve(__dirname, '../../deploy/home/plan.mjs');
  const m = JSON.stringify({ freeGb: 420, ramGb: 16, lineMbps: 300, connections: 20, pins: false });
  const run = (...a: string[]) => execFileSync(process.execPath, ['--no-warnings', cli, ...a], { encoding: 'utf8' });
  it('recommends, shows, changes one value, writes .env lines', () => {
    const plan = run('recommend', m).trim();
    expect(JSON.parse(plan)).toMatchObject({ parts: 8 });
    const shown = run('show', m, plan);
    expect(shown).toMatch(/1\. Title openings/);
    expect(shown).toMatch(/Start .* Re-open .* Resume .* Jump/);
    expect(shown).toMatch(/recommended/);
    expect(shown).not.toMatch(/Keep openings/); // no pins: nothing to keep
    const two = JSON.parse(run('set', m, plan, '4', '2'));
    expect(two.parts).toBe(2);
    expect(run('show', m, JSON.stringify(two))).not.toMatch(/recommended/);
    expect(run('env', m, plan)).toMatch(/^RCLONE_STREAMS=8$/m);
  });
});

describe('server: Settings › Setup › Storage and speed', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  const deps = (env: NodeJS.ProcessEnv = {}) => ({ updaterDir: join(dir, 'updater'), cacheDir: dir, canApply: () => true, connections: () => 20, env, ramBytes: 32 * 1024 ** 3 });
  it('a new server: the recommendation for this machine, nothing running yet', () => {
    dir = mkdtempSync(join(tmpdir(), 'storage-'));
    const v = storageView(deps({ LINE_MBPS: '400' }));
    expect(v.current).toBeUndefined();
    expect(v.machine).toMatchObject({ ramGb: 32, lineMbps: 400, connections: 20, pins: false });
    expect(v.machine.freeGb).toBeGreaterThan(0);
    expect(v.estimates.recommended.diskGb).toBe(v.recommended.openingsGb + v.recommended.recentGb + v.recommended.streamGb);
  });
  it('measures the line in pieces the speed test allows; a refusal is "not measured", never a speed of 0', async () => {
    dir = mkdtempSync(join(tmpdir(), 'storage-'));
    const site = (limit: number) => (async (u: string | URL | Request, o?: RequestInit) => {
      o?.signal?.throwIfAborted();
      await new Promise((r) => setTimeout(r, 20));
      return Number(new URL(String(u)).searchParams.get('bytes')) > limit ? new Response('no', { status: 403 }) : new Response(new Uint8Array(1_000_000));
    }) as typeof fetch;
    expect(await measureLine(deps(), site(100_000_000), 300)).toBeGreaterThan(20);
    expect(await measureLine(deps(), site(0), 300)).toBeUndefined();
  });
  it('Save hands the plan to the updater (kept inside the limits) and shows it as waiting', () => {
    dir = mkdtempSync(join(tmpdir(), 'storage-'));
    const d = deps();
    const saved = queueStorage(d, { openingsGb: 30, recentGb: 20, streamGb: 40, parts: 40, keepDays: 30 });
    expect(saved.parts).toBe(16);
    const file = readFileSync(join(d.updaterDir, 'storage.env'), 'utf8');
    expect(file).toMatch(/^VFS_CACHE_MAX_GB=40$/m);
    expect(file).toMatch(/^RCLONE_STREAMS=16$/m);
    expect(storageView(d).pending?.plan).toEqual(saved);
  });
  it('after the updater: the plan running now and the result', () => {
    dir = mkdtempSync(join(tmpdir(), 'storage-'));
    const d = deps({ STORAGE_OPENINGS_GB: '25', STORAGE_RECENT_GB: '30', VFS_CACHE_MAX_GB: '35', RCLONE_STREAMS: '8', STORAGE_KEEP_DAYS: '30' });
    queueStorage(d, {});
    rmSync(join(d.updaterDir, 'storage.env'));
    writeFileSync(join(d.updaterDir, 'storage-result.json'), JSON.stringify({ at: 1, ok: true, detail: 'In use now' }));
    const v = storageView(d);
    expect(v.current).toEqual({ openingsGb: 25, recentGb: 30, streamGb: 35, parts: 8, keepDays: 30 });
    expect(v.pending).toBeUndefined();
    expect(v.result).toMatchObject({ ok: true, detail: 'In use now' });
  });
});

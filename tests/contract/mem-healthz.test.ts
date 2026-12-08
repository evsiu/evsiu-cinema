// Round 8 contract: /healthz carries the head store's memory status in live mode; /api/admin/headstore exposes the
// controller's full snapshot; the head store lives on disk (never /dev/shm) and the env names match deploy/compose.yml.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import type { LiveCatalog } from '../../server/src/catalog/catalog';
import { loadConfig } from '../../server/src/config';
import { IDS } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let catalog: LiveCatalog;
let sid = '';

beforeAll(async () => {
  fakes = await startFakes({ media: { body: Buffer.alloc(4096, 7), type: 'video/mp4' } });
  const cacheDir = mkdtempSync(join(tmpdir(), 'evsiu-memhz-'));
  // fake /proc and cgroup files, as deploy/compose.yml mounts them
  const host = join(cacheDir, 'host-meminfo');
  const lxc = join(cacheDir, 'lxc-meminfo');
  const cg = mkdtempSync(join(tmpdir(), 'evsiu-memhz-cg-'));
  writeFileSync(host, 'MemTotal: 100663296 kB\nMemAvailable: 52428800 kB\n'); // 50 GiB
  writeFileSync(lxc, 'MemTotal: 58720256 kB\nMemAvailable: 47185920 kB\n'); // 45 GiB
  writeFileSync(join(cg, 'memory.current'), String(10 * 1024 ** 3));
  writeFileSync(join(cg, 'memory.high'), String(52 * 1024 ** 3));
  writeFileSync(join(cg, 'memory.max'), String(56 * 1024 ** 3));
  writeFileSync(join(cg, 'memory.stat'), `anon ${6 * 1024 ** 3}\nfile ${4 * 1024 ** 3}\nshmem 0\n`);
  writeFileSync(join(cg, 'memory.pressure'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=10\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  const built = await buildApp(loadConfig({
    MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: cacheDir, WEB_DIR: '/nonexistent',
    HEADSTORE_DIR: join(cacheDir, 'heads'), HEADSTORE_GB: '1', HEADSTORE_PINNED_DIR: join(cacheDir, 'pinned'), HEADSTORE_PINNED_GB: '0.1',
    MEM_FLOOR_GB: '12', MEM_MEMINFO: lxc, MEM_HOST_MEMINFO: host, MEM_CGROUP_DIR: cg, MEM_PSI: join(cg, 'memory.pressure'), MEM_SELF_CGROUP_DIR: 'off', HEADSTORE_ADVISOR: 'read',
  }));
  app = built.app;
  catalog = built.catalog!;
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('memory status', () => {
  it('/healthz: warm / pinned / disk bytes, controller budget, mode, PSI, headroom', async () => {
    // let the controller's first tick land
    for (let i = 0; i < 50 && catalog.heads!.health().mode === 'init'; i++) await new Promise((r) => setTimeout(r, 20));
    const h = (await app.inject({ method: 'GET', url: '/healthz' })).json();
    expect(h.ok).toBe(true);
    expect(h.memory).toMatchObject({ warmBytes: 0, pinnedBytes: 0, diskBytes: 0, prefetch: true, psiSome10: 0 });
    // headroom = min(host 50 − 12, LXC 45 − 2, cgroup 52 − 10 + 4 − 2) GiB = 38 GiB
    expect(h.memory.headroomBytes).toBe(38 * 1024 ** 3);
    expect(['burst', 'steady']).toContain(h.memory.mode);
    expect(h.memory.budgetBytes).toBeGreaterThan(0);
    expect(h.memory.budgetBytes).toBeLessThanOrEqual(1e9); // never above the disk budget
  });
  it('/api/admin/headstore: the controller snapshot with every source it read', async () => {
    const snap = (await app.inject({ method: 'GET', url: '/api/admin/headstore', headers: { 'x-evsiu-session': sid } })).json();
    expect(snap.headStore.dir).not.toMatch(/^\/dev\/shm/);
    expect(snap.headStore.pinnedMaxBytes).toBe(0.1e9);
    expect(snap.headStore.memory).toMatchObject({ enabled: true, floorBytes: 12 * 1024 ** 3, hostAvailBytes: 50 * 1024 ** 3, lxcAvailBytes: 45 * 1024 ** 3 });
    expect(snap.headStore.memory.cgroups[0]).toMatchObject({ version: 2, limit: 52 * 1024 ** 3 });
  });
});

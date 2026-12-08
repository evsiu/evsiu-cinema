// Round 6: 8K in the start-path simulation (client links), rclone VFS cache detection (NVMe-warm starts).
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLASSES_8K, CLIENT_LINKS, LINES, runCell } from '../../shared/sim/startpath';
import { contiguousFrom, vfsCachedBytes } from '../../server/src/playback/vfscache';

const k8 = (id: string) => CLASSES_8K.find((c) => c.id === id)!;
const link = (id: string) => CLIENT_LINKS.find((l) => l.id === id)!.mbps;

describe('8K in the simulation', () => {
  it('a 100 Mb TV port carries 8K WEB but never the 8K remux, even RAM-warm on the fast line', () => {
    const web = runCell({ cls: k8('webdl8k'), state: 'ram', line: LINES[0], conns: 20, runs: 8, full: true, player: { clientMbps: link('tv-eth') } });
    const remux = runCell({ cls: k8('remux8k'), state: 'ram', line: LINES[0], conns: 20, runs: 8, full: true, player: { clientMbps: link('tv-eth') } });
    expect(web.stallPct).toBe(0);
    expect(remux.stallPct).toBe(100);
  });
  it('8K remux from cold on the median line over gigabit plays without stalls; on the evening line it cannot', () => {
    expect(runCell({ cls: k8('remux8k'), state: 'cold', line: LINES[0], conns: 20, runs: 6, full: true }).stallPct).toBe(0);
    expect(runCell({ cls: k8('remux8k'), state: 'ram', line: LINES[1], conns: 20, runs: 6, full: true }).stallPct).toBe(100);
  });
  it('a slower client link only adds start time when the file is already on the NAS', () => {
    const lan = runCell({ cls: k8('webdl8k'), state: 'ram', line: LINES[0], conns: 20, runs: 10, full: false });
    const wifi = runCell({ cls: k8('webdl8k'), state: 'ram', line: LINES[0], conns: 20, runs: 10, full: false, player: { clientMbps: link('wifi6') } });
    expect(wifi.ttffP50).toBeGreaterThan(lan.ttffP50);
    expect(lan.ttffP95).toBeLessThan(1000);
  });
});

describe('rclone VFS cache (NVMe tier) detection', () => {
  it('contiguous bytes from an offset over unordered / overlapping ranges', () => {
    const rs = [{ Pos: 64, Size: 36 }, { Pos: 0, Size: 50 }, { Pos: 40, Size: 30 }, { Pos: 200, Size: 10 }];
    expect(contiguousFrom(rs, 0)).toBe(100);
    expect(contiguousFrom(rs, 10)).toBe(90);
    expect(contiguousFrom(rs, 150)).toBe(0);
    expect(contiguousFrom([], 0)).toBe(0);
  });
  it('reads vfsMeta JSON for a file under the mount root; anything else is 0', async () => {
    const meta = mkdtempSync(join(tmpdir(), 'evsiu-vfsmeta-'));
    const f = join(meta, 'movies/X (2026)/X.mkv');
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, JSON.stringify({ ModTime: '2026-10-13T00:00:00Z', ATime: '2026-10-13T00:00:00Z', Size: 9e10, Rs: [{ Pos: 0, Size: 33554432 }, { Pos: 33554432, Size: 16777216 }], Fingerprint: 'x', Dirty: false }));
    const cfg = { metaDir: meta, mountRoot: '/mnt/remote' };
    expect(await vfsCachedBytes(cfg, '/mnt/remote/movies/X (2026)/X.mkv')).toBe(50331648);
    expect(await vfsCachedBytes(cfg, '/mnt/remote/movies/X (2026)/X.mkv', 50331648)).toBe(0);
    expect(await vfsCachedBytes(cfg, '/mnt/remote/movies/missing.mkv')).toBe(0);
    expect(await vfsCachedBytes(cfg, '/mnt/media/kept.mkv')).toBe(0);
    expect(await vfsCachedBytes(cfg, '/mnt/remote/../etc/passwd')).toBe(0);
    expect(await vfsCachedBytes({}, '/mnt/remote/movies/X (2026)/X.mkv')).toBe(0);
  });
});

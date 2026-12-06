// "Old design on Fire TV": a device must never keep running a shell older than the live build.
//  1. the service worker's cache is named per build (no more fixed 'evsiu-cinema-v1'), so activate retires older shells
//  2. on start, a page that finds the server on another build reloads into it at once (once per build, never mid-play)
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { startupReload } from '../../web/src/app/updateCheck';

const root = fileURLToPath(new URL('../../', import.meta.url));

describe('service worker cache is per build', () => {
  const sw = readFileSync(join(root, 'web/public/sw.js'), 'utf8');
  it('sw.js names its cache with the build placeholder and deletes every other shell cache on activate', () => {
    expect(sw).toContain("const VERSION = '__EVSIU_SHELL_CACHE__';");
    expect(sw).not.toContain("'evsiu-cinema-v1'");
    expect(sw).toMatch(/keys\.filter\(\(k\) => k !== VERSION && k !== 'evsiu-dl-v1'\)/);
  });
  it('the build writes the build\'s own cache name into dist sw.js, and refuses a worker that lost the placeholder', async () => {
    const { swVersion, SHELL_CACHE, SW_PLACEHOLDER } = await import('../../web/vite.config');
    expect(SHELL_CACHE).toMatch(/^evsiu-shell-[0-9a-z]+-\d+$/);
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-sw-'));
    writeFileSync(join(dir, 'sw.js'), sw);
    const p = swVersion() as unknown as { writeBundle(o: { dir: string }): void };
    p.writeBundle({ dir });
    const out = readFileSync(join(dir, 'sw.js'), 'utf8');
    expect(out).toContain(`const VERSION = '${SHELL_CACHE}';`);
    expect(out).not.toContain(SW_PLACEHOLDER);
    writeFileSync(join(dir, 'sw.js'), "const VERSION = 'fixed';");
    expect(() => p.writeBundle({ dir })).toThrow(/placeholder/);
  });
});

describe('start-up self-check', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  const served = { sha: 'abc1234', time: '2026-12-06T10:00:00Z' };
  it('reloads once into the served build', () => {
    const store = mem();
    const reload = vi.fn();
    expect(startupReload(served, false, store, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    // the reload landed on the old shell again (server still unreachable for the shell): no loop
    expect(startupReload(served, false, store, reload)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // a newer build later gets its own try
    expect(startupReload({ ...served, sha: 'def5678' }, false, store, reload)).toBe(true);
  });
  it('never while something plays, and not without storage to guard against a loop', () => {
    const reload = vi.fn();
    expect(startupReload(served, true, mem(), reload)).toBe(false);
    expect(startupReload(served, false, null, reload)).toBe(false);
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => undefined };
    expect(startupReload(served, false, throwing, reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

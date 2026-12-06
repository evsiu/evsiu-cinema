// Build stamping: every deploy path passes the commit into the image, so /healthz, /api/config and Settings > About
// name the real build. Live zzn showed "sha":"unknown" because neither the NAS installer nor the CI image passed BUILD_SHA.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(root, p), 'utf8');
type Info = { version: string; sha: string; time: string };
const mod = 'scripts/buildinfo.mjs';
const load = async () => (await import(/* @vite-ignore */ join(root, mod))) as { buildInfo(env: Record<string, string | undefined>): Info };

describe('build stamping', () => {
  it('a full CI sha becomes the short 7-character one; a short one is kept', async () => {
    const { buildInfo } = await load();
    expect(buildInfo({ BUILD_SHA: '6E5D330E13276EBA5F8D255DEE70E4587E9C2605' }).sha).toBe('6e5d330');
    expect(buildInfo({ BUILD_SHA: '6e5d330' }).sha).toBe('6e5d330');
    expect(buildInfo({ BUILD_SHA: '6e5d330', BUILD_TIME: '2026-12-06T00:00:00Z' }).time).toBe('2026-12-06T00:00:00Z');
  });
  it('the Dockerfile turns the build arg into the env the web and server builds read', () => {
    const d = read('Dockerfile');
    const arg = d.indexOf('ARG BUILD_SHA'), env = d.indexOf('ENV BUILD_SHA=$BUILD_SHA'), build = d.indexOf('npm run build');
    expect(arg).toBeGreaterThan(0);
    expect(env).toBeGreaterThan(arg);
    expect(build).toBeGreaterThan(env);
  });
  it('the CI image and the NAS installer both pass BUILD_SHA', () => {
    expect(read('.github/workflows/docker.yml')).toMatch(/build-args:\s*\|\s*\n\s*BUILD_SHA=\$\{\{ github\.sha \}\}/);
    expect(read('deploy/truenas/install.sh')).toMatch(/docker build --build-arg BUILD_SHA="\$VERSION"/);
  });
});

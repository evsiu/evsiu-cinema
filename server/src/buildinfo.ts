// Which build is running. The server bundle carries its own (scripts/build-server.mjs defines __SERVER_BUILD__); the web bundle it
// serves says which build it is in dist/web/build.json (web/vite.config.ts). Both are on /api/config and /healthz so a device's
// Settings > About, curl and the "update available" check all read the same facts. Pure reads, cached by file mtime.
import { statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BuildInfo, BuildReport } from '../../shared/api';

declare const __SERVER_BUILD__: BuildInfo | undefined;

const UNKNOWN: BuildInfo = { version: 'dev', sha: 'unknown', time: '' };
export const serverBuild: BuildInfo = typeof __SERVER_BUILD__ !== 'undefined' ? __SERVER_BUILD__ : UNKNOWN;

let cached: { path: string; mtime: number; info: BuildInfo | null } | null = null;
/** the web bundle's build.json, or null when the bundle predates it / is not there (dev, tests) */
export function webBuild(webDir: string): BuildInfo | null {
  const path = join(webDir, 'build.json');
  try {
    const mtime = statSync(path).mtimeMs;
    if (cached && cached.path === path && cached.mtime === mtime) return cached.info;
    const j = JSON.parse(readFileSync(path, 'utf8')) as Partial<BuildInfo>;
    const info = typeof j.sha === 'string' && typeof j.time === 'string' ? { version: String(j.version ?? ''), sha: j.sha, time: j.time } : null;
    cached = { path, mtime, info };
    return info;
  } catch {
    return null;
  }
}

export function buildReport(webDir: string): BuildReport {
  return { server: serverBuild, web: webBuild(webDir) };
}

// What a build is: package version, git commit (short) and the time it was made. Shared by the web build (vite define +
// dist/web/build.json) and the server bundle (esbuild define), so Settings > About and /healthz name the same thing.
// BUILD_SHA / BUILD_TIME override (a Docker build has no .git: pass `--build-arg BUILD_SHA=$(git rev-parse --short HEAD)`).
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function buildInfo(env = process.env) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  let sha = (env.BUILD_SHA ?? env.GIT_SHA ?? '').trim();
  if (/^[0-9a-f]{8,40}$/i.test(sha)) sha = sha.slice(0, 7).toLowerCase(); // CI passes the full github.sha; every place shows the short one
  if (!sha) {
    try {
      sha = execSync('git rev-parse --short=7 HEAD', { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      sha = '';
    }
  }
  return { version: String(pkg.version), sha: sha || 'unknown', time: env.BUILD_TIME || new Date().toISOString() };
}

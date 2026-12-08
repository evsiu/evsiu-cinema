#!/usr/bin/env node
// Which blocklisted releases are really bad? Verifies every Sonarr / Radarr blocklist entry against the Usenet provider's articles.
// Read-only unless --apply. Run on the NAS host:   node scripts/blocklist-truth.mjs --help
// Plain node: the TypeScript core (server/src/pipeline/blocklist-truth.ts) is bundled on the fly with the repo's esbuild; inside the container the
// prebuilt server/dist/blocklist-truth.mjs (npm run build:server) is used instead.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'server/dist/blocklist-truth.mjs');
let mod;
let tmp;
try {
  const { build } = await import('esbuild');
  tmp = mkdtempSync(join(tmpdir(), 'blocklist-truth-'));
  const outfile = join(tmp, 'truth.mjs');
  await build({ entryPoints: [join(root, 'server/src/pipeline/blocklist-truth.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent' });
  mod = await import(pathToFileURL(outfile).href);
} catch (e) {
  if (!existsSync(dist)) {
    console.error(`blocklist-truth: esbuild is not available (${e.code ?? e.message}) and ${dist} does not exist. Run "npm ci && npm run build:server" first.`);
    process.exit(2);
  }
  mod = await import(pathToFileURL(dist).href);
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}
process.exitCode = await mod.main(process.argv.slice(2));

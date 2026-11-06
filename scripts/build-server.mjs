// Bundles server/src (+ shared/) into server/dist/index.js. node_modules stay external.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { buildInfo } from './buildinfo.mjs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
await build({
  entryPoints: [new URL('../server/src/index.ts', import.meta.url).pathname],
  outfile: new URL('../server/dist/index.js', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  external: [...Object.keys(pkg.dependencies ?? {}), '@jellyfin/sdk/*'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  define: { __SERVER_BUILD__: JSON.stringify(buildInfo()) },
  logLevel: 'info',
});
// the blocklist-truth CLI (scripts/blocklist-truth.mjs) as a standalone bundle, for use inside the container
await build({
  entryPoints: [new URL('../server/src/blocklist-truth.ts', import.meta.url).pathname],
  outfile: new URL('../server/dist/blocklist-truth.mjs', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  logLevel: 'warning',
});

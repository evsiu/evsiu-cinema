// Builds the LG webOS package:  node clients/webos/build-webos.mjs   (run from anywhere; needs `npm ci` at the repo root
// and `npm ci --prefix clients/webos` for ares-package)
//   1. vite build (classic bundle, hash router, first-run server screen) → dist/webos/
//   2. appinfo.json (version from the root package.json) + icons → dist/webos/
//   3. ares-package (@webos-tools/cli) → dist/webos-ipk/com.evsiu.cinema_<version>_all.ipk
// Install: ares-setup-device (TV in Developer Mode) → ares-install --device tv dist/webos-ipk/*.ipk (see README.md).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const out = join(root, 'dist/webos');
const ipkDir = join(root, 'dist/webos-ipk');
const rawVersion = (process.env.EVSIU_VERSION_NAME || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).replace(/^v/, '');
// webOS accepts x.y.z only: a build label such as 0.17.26-zzn packages as 0.17.26
const version = /^(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(rawVersion)?.[1];
if (!version) throw new Error(`webOS needs an x.y.z version, got "${rawVersion}"`);

execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--config', join(here, 'vite.webos.config.ts')], { cwd: root, stdio: 'inherit' });

const info = JSON.parse(readFileSync(join(here, 'app/appinfo.json'), 'utf8'));
info.version = version;
writeFileSync(join(out, 'appinfo.json'), `${JSON.stringify(info, null, 2)}\n`);
for (const f of ['icon.png', 'largeIcon.png', 'splash.png']) copyFileSync(join(here, 'app', f), join(out, f));

const ares = join(here, 'node_modules/.bin/ares-package');
if (!existsSync(ares)) {
  console.log(`dist/webos ready; ares-package not installed (npm ci --prefix clients/webos) — no .ipk built`);
  process.exit(0);
}
mkdirSync(ipkDir, { recursive: true });
// --no-minify: the bundle is already minified by Vite; re-minifying 1 MB of JS with terser only costs time
execFileSync(ares, ['--no-minify', '--outdir', ipkDir, out], { stdio: 'inherit' });
const ipk = readdirSync(ipkDir).filter((f) => f.endsWith('.ipk'));
console.log(`webOS package: ${ipk.map((f) => join('dist/webos-ipk', f)).join(', ')}`);

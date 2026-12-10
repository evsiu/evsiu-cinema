// Builds the LG webOS package:  node clients/webos/build-webos.mjs   (run from anywhere; `npm ci --prefix clients/webos` for ares-package)
//   1. the launcher (app/index.html + launcher.js + launcher.css), appinfo.json (version from the root package.json) and icons → dist/webos/
//   2. ares-package (@webos-tools/cli) → dist/webos-ipk/com.evsiu.cinema_<version>_all.ipk
// The package is only the launcher: it shows the home server's own web app, so the TV runs whatever the NAS serves (README.md).
// Install: ares-setup-device (TV in Developer Mode) → ares-install --device tv dist/webos-ipk/*.ipk (see README.md).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const info = JSON.parse(readFileSync(join(here, 'app/appinfo.json'), 'utf8'));
info.version = version;
writeFileSync(join(out, 'appinfo.json'), `${JSON.stringify(info, null, 2)}\n`);
for (const f of ['index.html', 'launcher.js', 'launcher.css', 'icon.png', 'largeIcon.png', 'splash.png']) copyFileSync(join(here, 'app', f), join(out, f));

const ares = join(here, 'node_modules/.bin/ares-package');
if (!existsSync(ares)) {
  console.log(`dist/webos ready; ares-package not installed (npm ci --prefix clients/webos) — no .ipk built`);
  process.exit(0);
}
rmSync(ipkDir, { recursive: true, force: true });
mkdirSync(ipkDir, { recursive: true });
execFileSync(ares, ['--outdir', ipkDir, out], { stdio: 'inherit' });
const ipk = readdirSync(ipkDir).filter((f) => f.endsWith('.ipk'));
console.log(`webOS package: ${ipk.map((f) => join('dist/webos-ipk', f)).join(', ')}`);

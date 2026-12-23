// Builds the Samsung TV app: a classic (non-module) bundle for Chromium 85 (Tizen 6.5), hash router, LiveSource.
//   npm run build:tizen   → dist/tizen/            what gets packaged + signed (Tizen VS Code extension, or tizen-webos.yml)
//                         → dist/web/tv/samsung/   the same app, served by the home server (when dist/web is built)
//
// An installed TV always runs the version its server has: the package starts with tizen/boot.js, which loads
// <server>/tv/samsung/start.js and only falls back to the copy in the package (first run, server away or older than this). So a
// server update is a TV update, and the package is installed once. The page itself stays the packaged one, so Samsung's own
// APIs (AVPlay: 4K HDR10+ and Atmos) keep working, which they would not inside a frame of the server's page.
// The server address is asked for on first run (home-network address; the Cloudflare tunnel can't stream video).
import { execSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

execSync('npx vite build --config web/vite.tizen.config.ts', { stdio: 'inherit', env: { ...process.env } });
const assets = readdirSync('dist/tizen/assets');
const js = assets.filter((f) => /^app-.*\.js$/.test(f));
const css = assets.filter((f) => f.endsWith('.css'));
if (js.length !== 1 || css.length !== 1) throw new Error(`expected one script and one stylesheet, got ${[...js, ...css].join(', ')}`);

// start.js: loads this build's own files from wherever it was itself loaded (the server or the package)
writeFileSync('dist/tizen/start.js', readFileSync('tizen/start.js', 'utf8').replace('__APP__', `assets/${js[0]}`).replace('__CSS__', `assets/${css[0]}`));
copyFileSync('tizen/boot.js', 'dist/tizen/boot.js');
let html = readFileSync('dist/tizen/index.html', 'utf8');
const before = html;
html = html.replace(/<script defer src="\.\/assets\/app-[^"]+"><\/script>/, '<script defer src="./boot.js"></script>').replace(/\s*<link rel="stylesheet" href="\.\/assets\/[^"]+">/, '');
if (html === before || /assets\//.test(html)) throw new Error('dist/tizen/index.html: the app script or stylesheet was not where it is expected');
writeFileSync('dist/tizen/index.html', html);

const version = JSON.parse(readFileSync('package.json', 'utf8')).version.replace(/[-+].*$/, '');
writeFileSync('dist/tizen/config.xml', readFileSync('tizen/config.xml', 'utf8').replace(/(id="http:\/\/evsiu\.com\/cinema" version=")[^"]+"/, `$1${version}"`));
copyFileSync('web/public/icons/icon-512.png', 'dist/tizen/icon.png');
console.log('dist/tizen ready (classic bundle, Chromium 85 target). Package + sign it with the Tizen VS Code extension (docs/tizen.md).');

if (existsSync('dist/web/index.html')) {
  const out = 'dist/web/tv/samsung';
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // (libass runs in a worker, which must come from the page's own place: the package's copy is used)
  cpSync('dist/tizen/assets', `${out}/assets`, { recursive: true });
  copyFileSync('dist/tizen/start.js', `${out}/start.js`);
  execSync(`node scripts/precompress.mjs ${out}`, { stdio: 'inherit' });
}

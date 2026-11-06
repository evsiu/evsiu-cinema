// Build the swarm loader lab (web/loader-lab) and take filmstrips.
//   node scripts/loader-lab.mjs [outDir] [--shots] [--standalone docs/swarm-loader-lab.html]
// Output: <outDir>/index.html + lab.js (open directly, no server needed) and, with --shots, <outDir>/strip-<id>.png (7 rows of 5-8 frames at
// 2x device pixels, rendered by the real WebGL shader) + gallery.png. --standalone writes ONE html file with the script and styles inline
// (no external dependency), ready to publish as an artifact.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flagVal = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const out = resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--standalone') ?? 'loader-lab-out');
mkdirSync(out, { recursive: true });
await build({ entryPoints: ['web/loader-lab/lab.ts'], bundle: true, outfile: `${out}/lab.js`, format: 'iife', target: 'chrome85', minify: args.includes('--min') });
copyFileSync('web/loader-lab/index.html', `${out}/index.html`);
console.log('built', out);

const standalone = flagVal('--standalone');
if (standalone) {
  const r = await build({ entryPoints: ['web/loader-lab/lab.ts'], bundle: true, write: false, format: 'iife', target: 'chrome85', minify: true });
  const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = readFileSync('web/loader-lab/index.html', 'utf8').replace('<script src="lab.js"></script>', () => `<script>${js}</script>`);
  mkdirSync(resolve(standalone, '..'), { recursive: true });
  writeFileSync(standalone, html);
  console.log('standalone', standalone, `${(html.length / 1024).toFixed(0)} KB`);
}

if (args.includes('--shots')) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 1100 }, deviceScaleFactor: 2 });
  const url = pathToFileURL(`${out}/index.html`).href;
  const ids = (await import('node:fs')).readFileSync('web/src/fx/swarmScenes.ts', 'utf8').match(/^\s+id: '([a-z]+)',$/gm).map((l) => l.match(/'([a-z]+)'/)[1]);
  for (const id of ids) {
    await page.goto(`${url}?strip=${id}&dpr=2`);
    await page.waitForSelector('#strip canvas');
    await (await page.$('#strip')).screenshot({ path: `${out}/strip-${id}.png` });
  }
  await page.goto(`${url}?dpr=2`);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/gallery.png`, fullPage: true });
  await browser.close();
  console.log('shots written', ids.length);
}

// Build the loader lab (web/loader-lab) into one folder and take a filmstrip PNG per concept.
//   node scripts/loader-lab.mjs [outDir] [--shots]
// Output: <outDir>/index.html + lab.js (open directly, no server needed) and, with --shots, <outDir>/strip-<id>.png (4 rows x 6 frames).
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const out = resolve(args.find((a) => !a.startsWith('--')) ?? 'loader-lab-out');
mkdirSync(out, { recursive: true });
await build({ entryPoints: ['web/loader-lab/lab.ts'], bundle: true, outfile: `${out}/lab.js`, format: 'iife', target: 'chrome90', minify: false });
copyFileSync('web/loader-lab/index.html', `${out}/index.html`);
console.log('built', out);

if (args.includes('--shots')) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1180, height: 1000 }, deviceScaleFactor: 2 });
  const url = pathToFileURL(`${out}/index.html`).href;
  await page.goto(url);
  const ids = await page.$$eval('.card', (cs) => cs.map((c) => c.dataset.id));
  for (const id of ids) {
    for (const low of [false, true]) {
      if (low && !args.includes('--low')) continue;
      await page.goto(`${url}?strip=${id}${low ? '&low' : ''}`);
      await page.waitForSelector('#strip canvas');
      await (await page.$('#strip')).screenshot({ path: `${out}/strip-${id}${low ? '-low' : ''}.png` });
    }
  }
  await page.goto(url);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/gallery.png`, fullPage: true });
  await browser.close();
  console.log('shots written', ids.length);
}

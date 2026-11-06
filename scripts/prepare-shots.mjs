// Screenshots of the real Preparing screen at the three sizes that matter (and a crop of the loader at device pixels, to judge sharpness).
//   node scripts/prepare-shots.mjs --base http://127.0.0.1:5551 --tag after --out docs/swarm-loader-assets [--movie m-ashfall] [--episode s-lowtide]
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : a), []));
const base = args.base ?? 'http://127.0.0.1:5551';
const tag = args.tag ?? 'shot';
const out = args.out ?? 'docs/swarm-loader-assets';
mkdirSync(out, { recursive: true });
const sizes = [
  { name: '1920x1080', w: 1920, h: 1080, dpr: 1, tv: true },
  { name: '1280x720', w: 1280, h: 720, dpr: 1.5, tv: false },
  { name: '390x844', w: 390, h: 844, dpr: 3, tv: false },
];
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
for (const s of sizes) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.dpr, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto(`${base}/profiles?mockSpeed=1`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${base}/profiles?mockSpeed=1`);
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('home').waitFor();
  const kinds = args.episode ? ['movie'] : ['movie'];
  for (const kind of kinds) {
    await page.goto(`${base}/title/movie/${args.movie ?? 'm-ashfall'}`);
    await page.getByTestId('title-play').click();
    await page.getByTestId('prepare').waitFor();
    for (const step of ['searching', 'found']) {
      await page.waitForSelector(`[data-testid=prepare][data-step=${step}]`, { timeout: 30000 }).catch(() => undefined);
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${out}/prepare-${tag}-${kind}-${s.name}-${step}.png` });
    }
    const box = await page.locator('.prepare-loader, .meta-loader').first().boundingBox();
    if (box) await page.screenshot({ path: `${out}/prepare-${tag}-loader-crop-${s.name}.png`, clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
  }
  await ctx.close();
}
await browser.close();

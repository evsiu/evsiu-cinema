// Round 9: screenshots and short screen recordings for the report.
//   node scripts/shots-r9.mjs --base http://127.0.0.1:4318 --out <dir> [--label after]
// Screens: profiles, Home, a title page, search — at 3440×1440 web, 1920 TV, 390×844 phone (night; day for web + TV).
// Recordings (Playwright video, webm): Home → title → Back, the hero preview, the expanded-tile preview — 3440 and 1920.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const BASE = args.base ?? 'http://127.0.0.1:4318';
const OUT = args.out ?? 'test-results/r9-shots';
const LABEL = args.label ?? 'after';
const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36';
const VIEWS = {
  web3440: { viewport: { width: 3440, height: 1440 }, layout: 'web', glass: 'full' },
  tv1920: { viewport: { width: 1920, height: 1080 }, layout: 'tv', ua: TIZEN_UA },
  phone: { viewport: { width: 390, height: 844 }, layout: 'web', dpr: 3, mobile: true },
};
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

async function ctxFor(v, theme, video) {
  const ctx = await browser.newContext({ viewport: v.viewport, deviceScaleFactor: v.dpr ?? 1, isMobile: !!v.mobile, hasTouch: !!v.mobile, serviceWorkers: 'block', ...(v.ua ? { userAgent: v.ua } : {}), ...(video ? { recordVideo: { dir: OUT, size: { width: Math.min(v.viewport.width, 1720), height: Math.round((Math.min(v.viewport.width, 1720) * v.viewport.height) / v.viewport.width) } } } : {}) });
  await ctx.addInitScript(([layout, theme]) => {
    localStorage.setItem('evsiu.cinema.layout', JSON.stringify(layout));
    if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
    if (theme === 'day') localStorage.setItem('evsiu.cinema.settings.anon', JSON.stringify({ theme: 'day' }));
  }, [v.layout, theme]);
  return ctx;
}
const q = (v) => `?mockSpeed=4${v.glass ? `&glass=${v.glass}` : ''}`;

async function setTheme(page, theme) {
  if (theme !== 'day') return;
  await page.goto(`${BASE}/settings`);
  for (let i = 0; i < 3 && (await page.evaluate(() => document.documentElement.dataset.theme)) !== 'day'; i++) await page.getByTestId('setting-theme').click();
}

for (const [name, v] of Object.entries(VIEWS)) {
  for (const theme of name === 'phone' ? ['night'] : ['night', 'day']) {
    const ctx = await ctxFor(v, theme, false);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/profiles${q(v)}`);
    await setTheme(page, theme);
    await page.goto(`${BASE}/profiles${q(v)}`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-profiles.png` });
    await page.goto(`${BASE}/${q(v)}`);
    await page.getByTestId('home').waitFor();
    await page.waitForTimeout(2200);
    await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-home.png` });
    await page.goto(`${BASE}/title/movie/m-meridian${q(v)}`);
    await page.getByTestId('title-page').waitFor();
    await page.waitForTimeout(1800);
    await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-title.png` });
    await page.goto(`${BASE}/search${q(v)}`);
    await page.getByTestId('search-page').waitFor();
    await page.getByTestId('search-input').fill('the');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-search.png` });
    if (name !== 'tv1920') {
      await page.goto(`${BASE}/${q(v)}`);
      await page.getByTestId('home').waitFor();
      const box = page.getByTestId('top-search-input');
      if (await box.count()) {
        await box.fill('lo');
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${OUT}/${LABEL}-${name}-${theme}-topsearch.png` });
      }
    }
    await ctx.close();
  }
}

// recordings
for (const name of ['web3440', 'tv1920']) {
  const v = { ...VIEWS[name], glass: 'full' };
  const ctx = await ctxFor(v, 'night', true);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/${q(v)}`);
  await page.getByTestId('home').waitFor();
  await page.waitForTimeout(1200);
  // hero preview: dwell on the hero (3 s) → the muted preview crossfades in
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(6500);
  // rows: Down twice, dwell on a poster → it expands into the preview panel
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(500);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(3600);
  // Home → title (FLIP) → Back (reverse zoom)
  await page.keyboard.press('Enter');
  await page.waitForTimeout(2500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(2500);
  await page.close();
  await ctx.close();
  console.log(`${name}: recorded`);
}
await browser.close();
console.log(`shots → ${OUT}`);

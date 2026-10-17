// Round 9: image sharpness audit — for every image the app shows, the delivered intrinsic width (naturalWidth) against
// the displayed width in device pixels × the largest scale it is shown at (focus 1.10 / 1.08, Ken Burns 1.06).
//   node scripts/bench-images.mjs --base http://127.0.0.1:4319 [--out bench-results/images.json] [--label after]
// Needs a live-fake stack started with REAL_IMAGES=1 (tests/live-fake/run.ts), so the fake TMDB answers each size class
// with an image of that width. Viewports: 3440×1440 desktop (Edison's monitor, DPR 1), 1920×1080 TV (Tizen UA), and a
// 390×844 phone at DPR 3. Pages: Home (hero, posters, Top 10, Up Next tiles, logos), a title page (backdrop, logo,
// episode stills, cast headshots), a person page.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const BASE = args.base ?? 'http://127.0.0.1:4319';
const OUT = args.out ?? 'bench-results/images.json';
const LABEL = args.label ?? 'latest';
const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36';
const VIEWS = [
  { name: 'web 3440×1440', viewport: { width: 3440, height: 1440 }, dpr: 1, layout: 'web' },
  { name: 'TV 1920×1080', viewport: { width: 1920, height: 1080 }, dpr: 1, ua: TIZEN_UA, layout: 'tv' },
  { name: 'phone 390×844 @3x', viewport: { width: 390, height: 844 }, dpr: 3, layout: 'web', mobile: true },
];

const COLLECT = () => {
  const kind = (img) => {
    if (img.closest('.hero-art')) return 'hero backdrop';
    if (img.closest('.title-backdrop')) return 'title backdrop';
    if (img.closest('.hero-logo, .title-logo')) return 'title logo';
    if (img.closest('.top10-card')) return 'Top 10 poster';
    if (img.closest('.poster-card')) return 'poster';
    if (img.closest('.land-card .fx-logo')) return 'tile logo';
    if (img.closest('.episode-card, .ep-card, .episode')) return 'episode still';
    if (img.closest('.land-card')) return 'Up Next tile';
    if (img.closest('.person-photo, .person-hero, .person-page .person-photo')) return 'cast headshot';
    return null;
  };
  const scaleOf = (img) => (img.closest('.kenburns, .hero-art, .title-backdrop') ? 1.06 : img.closest('.land-card') ? 1.08 : img.closest('.poster-card, .top10-card') ? 1.1 : img.closest('.card') ? 1.08 : 1);
  const out = [];
  for (const img of document.querySelectorAll('#main img.art')) {
    if (!img.src.includes('/api/img') || !img.complete || !img.naturalWidth) continue;
    const r = img.getBoundingClientRect();
    if (r.width < 4 || r.bottom < 0 || r.top > innerHeight * 2) continue;
    const k = kind(img);
    if (!k) continue;
    // the width the eye gets: box width × DPR × the largest scale; a 16:9 backdrop covering a taller box (phone) shows
    // a slice of a wider image. (Aspect from the art type, not the delivered file: the fake upstream's fixtures are
    // all 16:9 noise, which would turn every poster into a crop.)
    const backdrop = k === 'hero backdrop' || k === 'title backdrop';
    const css = backdrop ? Math.max(r.width, (r.height * 16) / 9) : r.width;
    const shown = css * devicePixelRatio * scaleOf(img);
    out.push({ kind: k, display: Math.round(r.width), need: Math.round(shown), natural: img.naturalWidth, w: Number(new URL(img.src).searchParams.get('w')) || null, src: new URL(img.src).searchParams.get('src') });
  }
  return out;
};

async function audit(browser, v) {
  const ctx = await browser.newContext({ viewport: v.viewport, deviceScaleFactor: v.dpr, isMobile: !!v.mobile, hasTouch: !!v.mobile, serviceWorkers: 'block', ...(v.ua ? { userAgent: v.ua } : {}) });
  await ctx.addInitScript((layout) => localStorage.setItem('evsiu.cinema.layout', JSON.stringify(layout)), v.layout);
  const page = await ctx.newPage();
  await page.goto(`${BASE}/profiles`);
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await page.getByTestId('home').waitFor();
  const rows = [];
  const settle = async () => {
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1200);
  };
  await settle();
  rows.push(...(await page.evaluate(COLLECT)));
  // scroll so the lazy rows load, then look again
  await page.mouse.wheel(0, 900);
  await settle();
  rows.push(...(await page.evaluate(COLLECT)));
  await page.goto(`${BASE}/title/show/tmdb-tv-900101`).catch(() => {});
  await settle();
  if (!(await page.locator('[data-testid="title-page"]').count())) {
    await page.goto(`${BASE}/title/movie/tmdb-movie-900001`);
    await settle();
  }
  rows.push(...(await page.evaluate(COLLECT)));
  await page.mouse.wheel(0, 1400);
  await settle();
  rows.push(...(await page.evaluate(COLLECT)));
  await ctx.close();
  // per kind: worst ratio delivered/needed, median
  const by = {};
  for (const r of rows) (by[r.kind] ??= []).push(r);
  const res = {};
  for (const [k, xs] of Object.entries(by)) {
    const ratios = xs.map((x) => x.natural / x.need).sort((a, b) => a - b);
    const sharp = xs.filter((x) => x.natural >= x.need * 0.98).length;
    res[k] = { n: xs.length, sharp, minRatio: Math.round(ratios[0] * 100) / 100, medRatio: Math.round(ratios[Math.floor(ratios.length / 2)] * 100) / 100, example: xs[0] };
  }
  return res;
}

const browser = await chromium.launch();
const result = {};
for (const v of VIEWS) result[v.name] = await audit(browser, v);
await browser.close();
const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
prev[LABEL] = { at: new Date().toISOString(), result };
mkdirSync('bench-results', { recursive: true });
writeFileSync(OUT, JSON.stringify(prev, null, 1));
for (const [v, kinds] of Object.entries(result)) {
  console.log(`\n== ${v}`);
  for (const [k, s] of Object.entries(kinds)) console.log(`${k.padEnd(16)} sharp ${s.sharp}/${s.n}  delivered÷needed min ${s.minRatio} median ${s.medRatio}  e.g. shown ${s.example.display}px needs ${s.example.need}px got ${s.example.natural}px (w=${s.example.w})`);
}

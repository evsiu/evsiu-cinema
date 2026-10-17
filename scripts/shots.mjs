// Round-4 visual check: 1920×1080 (and phone 390×844) screenshots of the main surfaces → test-results/screens/r4-*.png
//   node scripts/shots.mjs [--only home,title] [--prefix r4] [--tv]   (needs `npm run build` first)
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const PORT = Number(process.env.SHOTS_PORT ?? 4350);
const BASE = `http://127.0.0.1:${PORT}`;
const PREFIX = typeof args.prefix === 'string' ? args.prefix : 'r4';
const ONLY = typeof args.only === 'string' ? args.only.split(',') : null;
const OUT = 'test-results/screens';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY || ONLY.includes(k);

async function up() {
  try {
    if ((await fetch(`${BASE}/healthz`)).ok) return null;
  } catch {}
  const p = spawn('node', ['server/dist/index.js'], { env: { ...process.env, MODE: 'mock', PORT: String(PORT), HOST: '127.0.0.1', WEB_DIR: 'dist/web', LOG_LEVEL: 'warn' }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return p;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

const server = await up();
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const TV = '?layout=tv&glass=full';
async function ctx(opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, serviceWorkers: 'block', ...opts });
  await c.addInitScript(() => {
    try {
      localStorage.setItem('evsiu.cinema.profile', '"u-edison"');
    } catch {}
  });
  return c;
}
const shot = (page, name) => page.screenshot({ path: `${OUT}/${PREFIX}-${name}.png` });
const settle = (page, ms = 900) => page.waitForTimeout(ms);
const key = async (page, k, n = 1, gap = 140) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await page.waitForTimeout(gap);
  }
};

try {
  const c = await ctx();
  const page = await c.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  if (want('home')) {
    await page.goto(`${BASE}/${TV}`);
    await page.waitForSelector('[data-testid="hero-play"]');
    await settle(page, 2200);
    await shot(page, 'home-hero');
  }
  if (want('rows')) {
    await page.goto(`${BASE}/${TV}`);
    await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]');
    await settle(page, 600);
    await key(page, 'ArrowDown', 3, 260);
    await key(page, 'ArrowRight', 2, 260);
    await page.waitForTimeout(160);
    await shot(page, 'home-rows');
  }
  if (want('sidebar')) {
    await page.goto(`${BASE}/${TV}`);
    await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]');
    await settle(page, 600);
    await key(page, 'ArrowDown', 1, 260);
    await key(page, 'ArrowLeft', 3, 200);
    await settle(page, 600);
    await shot(page, 'sidebar');
  }
  if (want('service')) {
    await page.goto(`${BASE}/service/netflix${TV}`);
    await page.waitForSelector('[data-testid="service-page"]');
    await settle(page, 1500);
    await shot(page, 'service');
  }
  if (want('title')) {
    await page.goto(`${BASE}/title/movie/m-meridian${TV}`);
    await page.waitForSelector('[data-testid="title-play"]');
    await settle(page, 1500);
    await shot(page, 'title');
  }
  if (want('search')) {
    await page.goto(`${BASE}/search${TV}`);
    await page.waitForSelector('[data-testid="search-keyboard"]');
    await settle(page, 400);
    for (const ch of 'the') {
      await page.getByTestId(`kb-${ch}`).click();
      await page.waitForTimeout(120);
    }
    await settle(page, 1200);
    await shot(page, 'search');
  }
  if (want('player')) {
    await page.goto(`${BASE}/play/m-tessellate${TV}`);
    await page.waitForFunction(() => (window.__evsiuPlayer?.video?.currentTime ?? 0) > 1.5, null, { timeout: 30000 });
    await key(page, 'ArrowDown', 1, 300);
    await settle(page, 700);
    await shot(page, 'player-tabs');
  }
  await c.close();
  if (want('phone')) {
    const p = await ctx({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const pg = await p.newPage();
    await pg.goto(`${BASE}/`);
    await pg.waitForSelector('[data-testid="home"]');
    await settle(pg, 1500);
    await shot(pg, 'phone-home');
    await pg.goto(`${BASE}/title/movie/m-meridian`);
    await pg.waitForSelector('[data-testid="title-play"]');
    await settle(pg, 1200);
    await shot(pg, 'phone-title');
    await p.close();
  }
} finally {
  await browser.close();
  server?.kill();
}
console.log('screens written to', OUT);

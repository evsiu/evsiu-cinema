// evsiu Media benchmarks: Playwright + Chrome DevTools Protocol against the production build.
//   node scripts/bench.mjs [--out bench-results/latest.json] [--label after] [--no-budgets]
// Profiles: unthrottled and 4× CPU throttle (≈ TV SoC). Mock mode (BFF MODE=mock) for UI metrics; the live-fake stack
// (real BFF MODE=live + fake Jellyfin/Seerr serving realistic artwork) for image bytes per home view.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const OUT = args.out ?? 'bench-results/latest.json';
const LABEL = args.label ?? 'latest';
const BROWSE_SEC = Number(process.env.BENCH_BROWSE_SEC ?? 300);
const MOCK = 'http://127.0.0.1:4340';
const LIVE = 'http://127.0.0.1:4341';
const PREWARM_DWELL_MS = 20_000;

import { BUDGETS, MEDIAN_JUDGED } from './bench-budgets.mjs';

function start(cmd, argv, env, url) {
  // own process group, so npx → tsx → node all stop at the end
  const p = spawn(cmd, argv, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'], detached: true });
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      try {
        if ((await fetch(url)).ok) return resolve(p);
      } catch {
        /* not yet */
      }
      if (Date.now() - t0 > 60_000) return reject(new Error(`server ${url} did not start`));
      setTimeout(tick, 250);
    };
    tick();
  });
}

const INIT = () => {
  try {
    if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
  } catch {}
  const w = window;
  w.__perf = { longtasks: 0, longtaskMs: 0, events: [], keys: [] };
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => { w.__perf.longtasks++; w.__perf.longtaskMs += e.duration; })).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => e.name === 'keydown' && w.__perf.events.push(e.duration))).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {}
  window.addEventListener('keydown', () => {
    const t0 = performance.now();
    // rAF fires right before the frame that paints the focus change; the macrotask after it lands after that paint
    requestAnimationFrame(() => setTimeout(() => w.__perf.keys.push(performance.now() - t0), 0));
  }, true);
};

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10;
};

// A Tizen 7 (2022+ Samsung) user agent: the app then selects glass-lite, asks the image proxy for WebP (no AVIF on
// Tizen) and enables the TV focus model, exactly as on the set.
const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36';
const NO_CARD_LAYERS = () => {
  const s = document.createElement('style');
  s.textContent = '.fx-lift,.card-art{will-change:auto!important}';
  (document.head ?? document.documentElement).appendChild(s);
};

async function newPage(browser, rate, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', ...(opts.tv ? { userAgent: TIZEN_UA } : {}) });
  await ctx.addInitScript(INIT);
  if (opts.noCardLayers) await ctx.addInitScript(`document.addEventListener('DOMContentLoaded', ${NO_CARD_LAYERS.toString()})`);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
  if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  return { ctx, page, cdp };
}

async function measureProfile(browser, name, rate, opts = {}) {
  const r = {};
  const np = (b, rt) => newPage(b, rt, opts);
  if (process.env.BENCH_VERBOSE) console.error('[bench]', name, 'cold load');
  // ---- cold load → first hero paint, home interactive ----
  {
    const { ctx, page, cdp } = await np(browser, rate);
    await cdp.send('Network.clearBrowserCache');
    await page.goto(`${MOCK}/${opts.query ?? ''}`, { waitUntil: 'commit' });
    r.coldHeroMs = Math.round(await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="hero"] img');
      return img && img.complete && img.naturalWidth > 0 ? performance.now() : false;
    }, null, { timeout: 30_000, polling: 'raf' }).then((h) => h.jsonValue()));
    r.homeInteractiveMs = Math.round(await page.waitForFunction(() => (document.querySelector('[data-testid="hero-play"][data-focused="true"]') ? performance.now() : false), null, { timeout: 30_000, polling: 'raf' }).then((h) => h.jsonValue()));
    r.lcpMs = Math.round(await page.evaluate(() => new Promise((res) => new PerformanceObserver((l) => { const e = l.getEntries(); res(e[e.length - 1]?.startTime ?? 0); }).observe({ type: 'largest-contentful-paint', buffered: true }))));
    await page.waitForTimeout(800);
    // ---- D-pad key → focus paint latency over 200 presses ----
    await page.evaluate(() => { window.__perf.keys = []; window.__perf.events = []; });
    const pattern = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'];
    for (let i = 0; i < 200; i++) {
      await page.keyboard.press(pattern[i % pattern.length]);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(500);
    const perf = await page.evaluate(() => window.__perf);
    r.keyP50 = pct(perf.keys, 50);
    r.keyP95 = pct(perf.keys, 95);
    r.keySamples = perf.keys.length;
    r.eventTimingP95 = pct(perf.events, 95) ?? '<16';
    r.longTasks = perf.longtasks;
    r.longTaskMs = Math.round(perf.longtaskMs);
    r.glass = await page.evaluate(() => document.documentElement.dataset.glass ?? '');
    await ctx.close();
  }
  if (opts.keysOnly) return r;
  if (process.env.BENCH_VERBOSE) console.error('[bench]', name, 'title open');
  // ---- title open: no dwell vs 400 ms dwell (prefetch window) ----
  // Down x4 lands on My List since Home lost its "Recently played" row; that row is short, so Right x5 reached its "See all" pill
  // (and opened /mylist, never a title page). Both runs stay on posters.
  for (const [key, dwell, downs, rights] of [['titleOpenNoDwellMs', 0, 4, 3], ['titleOpenDwellMs', 400, 4, 2]]) {
    const { ctx, page } = await np(browser, rate);
    await page.goto(`${MOCK}/`);
    await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]', { timeout: 30_000 });
    await page.waitForTimeout(600);
    for (let i = 0; i < downs; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(120); }
    for (let i = 0; i < rights; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(120); }
    // a short row (My List has a few titles, then See all): step back onto the last title, Enter must open a title page
    for (let i = 0; i < rights && (await page.evaluate(() => !document.querySelector('[data-focused="true"]')?.closest('[data-testid^="card-"]'))); i++) {
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(120);
    }
    if (dwell) await page.waitForTimeout(dwell);
    const t0 = await page.evaluate(() => performance.now());
    await page.keyboard.press('Enter');
    const t1 = await page.waitForFunction(() => (document.querySelector('[data-testid="title-page"] .title-name') ? performance.now() : false), null, { timeout: 20_000, polling: 'raf' }).then((h) => h.jsonValue());
    r[key] = Math.round(t1 - t0);
    await ctx.close();
  }
  if (process.env.BENCH_VERBOSE) console.error('[bench]', name, 'search typeahead');
  // ---- search typeahead (demo catalogue, then padded to a 5,000-title library) ----
  for (const [key, lib] of [['typeaheadMs', 0], ['typeahead5kMs', 5000]]) {
    const { ctx, page } = await np(browser, rate);
    await page.goto(`${MOCK}/search?library=${lib}`);
    const input = page.getByTestId('search-input');
    await input.waitFor();
    await input.click();
    await page.keyboard.type('lo', { delay: 80 });
    await page.waitForTimeout(800);
    await input.fill('');
    await page.waitForTimeout(400);
    await page.keyboard.type('pape', { delay: 80 });
    await page.waitForTimeout(400);
    const t0 = await page.evaluate(() => performance.now());
    await page.keyboard.press('r');
    // the suggestion list and data-ta-q are committed in the same React render; rAF → that frame is painted
    const t1 = await page.waitForFunction(() => (document.querySelector('[data-ta-q="paper"] .typeahead-item') ? new Promise((res) => requestAnimationFrame(() => res(performance.now()))) : false), null, { timeout: 10_000, polling: 'raf' }).then((h) => h.jsonValue());
    r[key] = Math.round(t1 - t0);
    if (lib) {
      // prove the synthetic titles are really in the index (else the 5k number would be the small-library number)
      await input.fill('harbor');
      await page.waitForTimeout(300);
      if (!(await page.locator('[data-testid^="ta-lib-"]').count())) throw new Error('synthetic library not loaded');
    }
    await ctx.close();
  }
  if (process.env.BENCH_VERBOSE) console.error('[bench]', name, 'TTFF: Ready title');
  // ---- TTFF: Ready title ----
  {
    const { ctx, page } = await np(browser, rate);
    await page.goto(`${MOCK}/title/movie/m-tessellate`);
    await page.getByTestId('title-play').waitFor();
    await page.waitForTimeout(500);
    const t0 = await page.evaluate(() => performance.now());
    await page.getByTestId('title-play').click();
    const t1 = await page.waitForFunction(() => {
      const v = window.__evsiuPlayer?.video;
      return v && v.currentTime > 0 && v.readyState >= 2 ? performance.now() : false;
    }, null, { timeout: 30_000, polling: 'raf' }).then((h) => h.jsonValue());
    r.ttffReadyMs = Math.round(t1 - t0);
    await ctx.close();
  }
  if (process.env.BENCH_VERBOSE) console.error('[bench]', name, 'TTFF: On-demand');
  // ---- TTFF: On-demand title after reading the title page for 20 s (pre-warm window) ----
  {
    const { ctx, page } = await np(browser, rate);
    await page.goto(`${MOCK}/title/movie/${name === 'unthrottled' ? 'm-halcyon' : 'm-marrow'}`);
    await page.getByTestId('title-play').waitFor();
    await page.waitForTimeout(PREWARM_DWELL_MS);
    const t0 = await page.evaluate(() => performance.now());
    await page.getByTestId('title-play').click();
    const t1 = await page.waitForFunction(() => {
      const v = window.__evsiuPlayer?.video;
      return v && v.currentTime > 0 && v.readyState >= 2 ? performance.now() : false;
    }, null, { timeout: 60_000, polling: 'raf' }).then((h) => h.jsonValue());
    r.ttffPrewarmMs = Math.round(t1 - t0);
    await ctx.close();
  }
  return r;
}

// Compositor layers on the home page (rows in view) + key latency, with and without per-card promotion. Backing memory
// is estimated as width × height × 4 bytes per content-drawing layer: an upper bound (Chromium only rasterises tiles
// near the viewport), but it moves with the layer count and size the way GPU memory does on the TV.
async function layerProfile(browser, rate, opts) {
  if (process.env.BENCH_VERBOSE) console.error('[bench] layers', rate, opts);
  const { ctx, page, cdp } = await newPage(browser, rate, opts);
  await page.goto(`${MOCK}/${opts.query ?? ''}`);
  await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]', { timeout: 30_000 });
  await page.waitForTimeout(800);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(150); }
  await page.waitForTimeout(800);
  await cdp.send('LayerTree.enable');
  const tree = new Promise((res) => cdp.once('LayerTree.layerTreeDidChange', (e) => res(e.layers ?? [])));
  await page.keyboard.press('ArrowRight');
  const layers = await Promise.race([tree, new Promise((res) => setTimeout(() => res(null), 5000))]);
  await cdp.send('LayerTree.disable');
  const drawing = (layers ?? []).filter((l) => l.drawsContent);
  const r = {
    layers: drawing.length,
    layerMB: Math.round(drawing.reduce((a, l) => a + l.width * l.height * 4, 0) / 1048576),
  };
  await page.evaluate(() => { window.__perf.keys = []; });
  const pattern = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp'];
  for (let i = 0; i < 120; i++) { await page.keyboard.press(pattern[i % pattern.length]); await page.waitForTimeout(60); }
  await page.waitForTimeout(400);
  const keys = await page.evaluate(() => window.__perf.keys);
  r.keyP95 = pct(keys, 95);
  await cdp.send('Performance.enable');
  const m = await cdp.send('Performance.getMetrics');
  r.heapMB = Math.round((m.metrics.find((x) => x.name === 'JSHeapUsedSize').value / 1048576) * 10) / 10;
  r.glass = await page.evaluate(() => document.documentElement.dataset.glass ?? '');
  // (WebP pinning on Tizen is asserted in e2e/tizen.spec.ts against the live BFF; mock artwork doesn't go through /api/img)
  await ctx.close();
  return r;
}

async function browseHeap(browser) {
  const { ctx, page, cdp } = await newPage(browser, 1);
  await page.goto(`${MOCK}/`);
  await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]');
  const stops = ['/', '/movies', '/shows', '/title/movie/m-meridian', '/search?q=hana', '/browse?kind=movie', '/title/show/s-lowtide', '/genre/scifi', '/mylist', '/live', '/sports'];
  const until = Date.now() + BROWSE_SEC * 1000;
  let i = 0;
  while (Date.now() < until) {
    await page.goto(`${MOCK}${stops[i++ % stops.length]}`).catch(() => {});
    await page.waitForTimeout(400);
    for (let k = 0; k < 12; k++) { await page.keyboard.press(k % 3 === 0 ? 'ArrowDown' : 'ArrowRight'); await page.waitForTimeout(70); }
    if (i % 7 === 0) {
      await page.goto(`${MOCK}/play/m-tessellate`);
      await page.waitForTimeout(2500);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(600);
    }
  }
  await page.goto(`${MOCK}/`);
  await page.waitForTimeout(1500);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const m = await cdp.send('Performance.getMetrics');
  const used = m.metrics.find((x) => x.name === 'JSHeapUsedSize').value;
  await ctx.close();
  return Math.round((used / 1048576) * 10) / 10;
}

async function imageBytesHome(browser) {
  const { ctx, page } = await newPage(browser, 1);
  await ctx.clearCookies();
  await page.goto(`${LIVE}/profiles`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${LIVE}/profiles`);
  await page.getByTestId('profile-edison').click();
  // the live-fake Jellyfin gives this admin account a password (the same step the b9-perf live spec takes)
  if (await page.getByTestId('pin-password').waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await page.waitForSelector('[data-testid="home"]');
  await page.waitForTimeout(3000);
  const res = await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/img')).map((e) => ({ bytes: e.encodedBodySize || e.transferSize, name: e.name })));
  await ctx.close();
  return { kb: Math.round(res.reduce((a, b) => a + b.bytes, 0) / 1024), count: res.length };
}

for (const u of [MOCK, LIVE]) {
  const busy = await fetch(`${u}/healthz`).then((r) => r.ok, () => false);
  if (busy) {
    console.error(`${u} is already serving (a stale bench server?) — stop it first so results come from this build.`);
    process.exit(2);
  }
}

const servers = [];
try {
  servers.push(await start('node', ['server/dist/index.js'], { MODE: 'mock', PORT: '4340', HOST: '127.0.0.1', WEB_DIR: 'dist/web', NODE_ENV: 'production', LOG_LEVEL: 'warn' }, `${MOCK}/healthz`));
  servers.push(await start('npx', ['tsx', 'tests/live-fake/run.ts'], { LIVE_PORT: '4341', REAL_IMAGES: '1', NODE_ENV: 'test' }, `${LIVE}/healthz`));
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'] });
  // --only unthrottled,cpu4x,once  re-runs selected groups and merges into an existing --out file
  const only = typeof args.only === 'string' ? args.only.split(',') : ['unthrottled', 'cpu4x', 'tv', 'once'];
  let prev = {};
  try { prev = JSON.parse(readFileSync(OUT, 'utf8')); } catch { /* fresh */ }
  const out = { unthrottled: {}, cpu4x: {}, tv: {}, tvFull: {}, layers: {}, once: {}, ...(typeof args.only === 'string' ? prev : {}), label: LABEL, at: new Date().toISOString(), browseSec: BROWSE_SEC, chromium: browser.version() };
  const save = () => { mkdirSync(dirname(OUT), { recursive: true }); writeFileSync(OUT, JSON.stringify(out, null, 2)); };
  if (only.includes('unthrottled')) { out.unthrottled = await measureProfile(browser, 'unthrottled', 1); console.log('unthrottled', out.unthrottled); save(); }
  if (only.includes('cpu4x')) { out.cpu4x = await measureProfile(browser, 'cpu4x', 4); console.log('cpu4x', out.cpu4x); save(); }
  if (only.includes('tv')) {
    // TV mode: Tizen UA (glass-lite, WebP artwork, TV focus model), 4× CPU, and a browser with a single raster thread
    // and no GPU rasterisation (closest headless stand-in for a TV SoC's raster budget)
    const tvBrowser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info', '--disable-gpu-rasterization', '--num-raster-threads=1'] });
    try {
      if (!args['layers-only']) {
        out.tv = await measureProfile(tvBrowser, 'tv', 4, { tv: true });
        console.log('tv', out.tv);
        save();
      }
      // the same TV profile with every focus effect on (?glass=full: tilt, layered parallax, wobble, live blur)
      out.tvFull = await measureProfile(tvBrowser, 'tvFull', 4, { tv: true, query: '?glass=full', keysOnly: true });
      console.log('tvFull', out.tvFull);
      save();
      out.layers = {
        tvCardLayers: await layerProfile(tvBrowser, 4, { tv: true }),
        tvNoCardLayers: await layerProfile(tvBrowser, 4, { tv: true, noCardLayers: true }),
        tvFullEffects: await layerProfile(tvBrowser, 4, { tv: true, query: '?glass=full' }),
        desktopCardLayers: await layerProfile(browser, 1, {}),
        desktopNoCardLayers: await layerProfile(browser, 1, { noCardLayers: true }),
      };
      console.log('layers', out.layers);
      save();
    } finally {
      await tvBrowser.close();
    }
  }
  if (only.includes('once')) {
    const img = await imageBytesHome(browser);
    out.once = { imageKBHome: img.kb, imageRequestsHome: img.count };
    save();
    out.once.heapMB = await browseHeap(browser);
    console.log('once', out.once);
    save();
  }
  await browser.close();
  const failures = [];
  if (!args['no-budgets']) {
    for (const [k, budget] of Object.entries(BUDGETS)) {
      // noisy single-run metrics are judged on the median of 7 runs (npm run bench:keys) instead
      if (MEDIAN_JUDGED.includes(k)) continue;
      const [grp, key] = k.split('.');
      const v = out[grp]?.[key];
      if (typeof v === 'number' && v > budget) failures.push(`${k} = ${v} > budget ${budget}`);
    }
  }
  console.log(failures.length ? `BUDGETS FAILED:\n  ${failures.join('\n  ')}` : 'all budgets met');
  process.exitCode = failures.length ? 1 : 0;
} finally {
  for (const s of servers) {
    try {
      process.kill(-s.pid, 'SIGTERM');
    } catch {
      s.kill('SIGTERM');
    }
  }
}

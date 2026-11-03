// Poster / title-art smoothness bench: a fast fling through a long Browse grid on a throttled "Fire TV" (4x CPU, Fire TV UA),
// with the image proxy faked in the page (latency + bandwidth, real JPEG bytes per requested width), so a before/after of the
// image loading path is comparable on one machine.
//   node scripts/posterbench.mjs --variants "before=/path/dist/web,after=dist/web" [--runs 5] [--cpu 4] [--items 1200] [--out bench-results/posterbench.json]
// Per run it reports: frame p50/p95/p99 and share of frames >33 ms while flinging, long tasks (count, total ms), image requests
// started / for tiles already gone by the time they finished ("wasted") / total bytes, blank-tile share right after the fling and
// the time until every visible poster has its picture, and the peak number of decoded <img> bitmaps held (src set) in the DOM.
// Needs `npm run build:server` and a web build per variant (the page is /browse?browseSynth=N&synthRemote=1 on the mock BFF).
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import sharp from 'sharp';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const RUNS = Number(args.runs ?? 5);
const CPU = Number(args.cpu ?? 4);
const ITEMS = Number(args.items ?? 1200);
const OUT = args.out ?? 'bench-results/posterbench.json';
const VARIANTS = String(args.variants ?? 'after=dist/web').split(',').map((s) => s.trim().split('=')).map(([n, d]) => ({ name: n, dir: d }));
const PORT = Number(args.port ?? 4366);
const STUB = !!args.stub; // control: every image is a tiny file, answered at once (what the page costs without image work)
const STEP = Number(args.step ?? 90); // px per frame of the fling
const FIRETV_UA = 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/85.0.4183.127 Mobile Safari/537.36';
/** fake proxy: TTFB and bandwidth of a NAS box behind a home link */
const LATENCY_MS = Number(args.latency ?? 90);
const BYTES_PER_MS = Number(args.bw ?? 1500); // ~1.5 MB/s shared (per request: no sharing modelled, the browser's own connection limit applies)

const servers = new Map();
async function baseFor(dir) {
  if (servers.has(dir)) return servers.get(dir).base;
  const port = PORT + servers.size;
  const base = `http://127.0.0.1:${port}`;
  const p = spawn('node', ['--disable-warning=ExperimentalWarning', 'server/dist/index.js'], { env: { ...process.env, MODE: 'mock', PORT: String(port), HOST: '127.0.0.1', WEB_DIR: dir, LOG_LEVEL: 'warn' }, stdio: 'ignore' });
  servers.set(dir, { base, p });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return base;
}
process.on('exit', () => servers.forEach((x) => x.p.kill()));

// real JPEG (WebP when asked) bytes at each requested width: a noisy gradient so the sizes resemble TMDB posters (342 px ≈ 35 KB)
const jpegs = new Map();
async function artBytes(w, webp) {
  const k = `${w}${webp ? 'w' : 'j'}`;
  if (jpegs.has(k)) return jpegs.get(k);
  const h = Math.round(w * 1.5);
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    const n = (Math.sin(x * 0.13) + Math.cos(y * 0.07)) * 40 + (((x * 7919 + y * 104729) >>> 3) & 31);
    raw[i] = 90 + n; raw[i + 1] = 60 + n * 0.6 + (y / h) * 80; raw[i + 2] = 130 - n * 0.5;
  }
  const img = sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  const body = await (webp ? img.webp({ quality: 80 }) : img.jpeg({ quality: 82 })).toBuffer();
  jpegs.set(k, body);
  return body;
}

const INIT = () => {
  try { localStorage.setItem('evsiu.cinema.profile', '"u-guest"'); } catch {}
  window.__frames = [];
  window.__long = [];
  let last = performance.now();
  const tick = (t) => { window.__frames.push(t - last); last = t; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch {}
};

const pct = (xs, p) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p + 0.5))] : 0);

async function run(browser, base) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, userAgent: FIRETV_UA, serviceWorkers: 'block' });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const reqs = new Map(); // url -> {start, end, bytes, aborted}
  await page.route('**/api/img?**', async (route) => {
    const u = new URL(route.request().url());
    const w = Number(u.searchParams.get('w') || 342);
    const webp = /image\/webp/.test(route.request().headers().accept || '');
    const rec = { start: Date.now(), end: 0, bytes: 0, w };
    reqs.set(route.request().url(), rec);
    rec.idx = Number((decodeURIComponent(u.searchParams.get('src') || '').match(/synth(\d+)/) || [])[1]);
    const body = STUB ? await artBytes(8, webp) : await artBytes(w, webp);
    rec.bytes = body.length;
    if (!STUB) await new Promise((r) => setTimeout(r, LATENCY_MS + body.length / BYTES_PER_MS));
    try {
      await route.fulfill({ status: 200, contentType: webp ? 'image/webp' : 'image/jpeg', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, body });
      rec.end = Date.now();
    } catch { rec.aborted = true; }
  });
  page.on('requestfailed', (r) => { const x = reqs.get(r.url()); if (x) x.aborted = true; });
  await page.goto(`${base}/profiles?mockSpeed=6`);
  await page.getByTestId('profile-edison').click().catch(() => {});
  await page.waitForTimeout(800);
  await page.goto(`${base}/browse?kind=movie&browseSynth=${ITEMS}&synthRemote=1`);
  await page.locator('.title-grid .poster-card').first().waitFor();
  // let the first screen settle (cold cache for every variant: new context)
  await page.waitForFunction(() => { const im = [...document.querySelectorAll('.poster-card img.art')]; return im.length > 0 && im.filter((i) => i.complete && i.naturalWidth > 0).length >= Math.min(8, im.length); }, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(500);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await page.evaluate(() => { window.__frames = []; window.__long = []; window.__peak = 0; window.__blank = []; window.__t0 = performance.now();
    window.__sample = setInterval(() => {
      const vh = innerHeight;
      const cards = [...document.querySelectorAll('.poster-card')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < vh && r.width > 0; });
      let blank = 0, bare = 0;
      for (const c of cards) {
        const i = c.querySelector('img.art');
        const ok = i && i.complete && i.naturalWidth > 0 && !i.classList.contains('art-loading');
        if (!ok) { blank++; if (!(i && (i.style.backgroundImage || i.style.backgroundColor))) bare++; }
      }
      if (cards.length) window.__blank.push([blank / cards.length, bare / cards.length]);
    }, 150); });
  reqs.clear();
  // the fling: wheel-like jumps (a held D-pad / a swipe): 1000 px every 50 ms for 3.5 s, then stop
  const flingMs = 3500;
  const t0 = Date.now();
  await page.evaluate(async ([ms, STEP]) => {
    const sc = document.querySelector('[data-scroll]') || document.scrollingElement;
    const t = performance.now();
    await new Promise((res) => {
      const y0 = (sc === document.scrollingElement ? window.scrollY : sc.scrollTop);
      const step = () => {
        const now = performance.now();
        if (now - t > ms) return res();
        // time-based: the same distance (STEP px per 16.7 ms) whatever frame rate this run manages
        const y = y0 + ((now - t) / 16.7) * STEP;
        (sc === document.scrollingElement ? window : sc).scrollTo(0, y);
        const bm = [...document.querySelectorAll('img.art')].filter((i) => i.getAttribute('src')).length;
        window.__peak = Math.max(window.__peak, bm);
        requestAnimationFrame(step);
      };
      step();
    });
  }, [flingMs, STEP]);
  const flingEnd = Date.now();
  const during = await page.evaluate(() => { clearInterval(window.__sample); return { frames: window.__frames.slice(), long: window.__long.slice(), blank: window.__blank.slice() }; });
  // right after the fling: how many visible posters are blank (no picture yet)
  const visible = () => page.evaluate(() => {
    const vh = innerHeight;
    const cards = [...document.querySelectorAll('.poster-card')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < vh && r.width > 0; });
    const done = cards.filter((c) => { const i = c.querySelector('img.art'); return i && i.complete && i.naturalWidth > 0 && !i.classList.contains('art-loading'); });
    return { total: cards.length, done: done.length };
  });
  const v0 = await visible();
  let settleMs = null;
  for (let i = 0; i < 80; i++) {
    const v = await visible();
    if (v.total && v.done === v.total) { settleMs = Date.now() - flingEnd; break; }
    await page.waitForTimeout(100);
  }
  const peak = await page.evaluate(() => window.__peak);
  // requests: started, finished after the fling began; "wasted" = response finished while the fling was still moving (tile long gone) or aborted
  const all = [...reqs.values()];
  const started = all.length;
  const fin = await page.evaluate(() => [...document.querySelectorAll('.poster-card img.art')].map((i) => Number((decodeURIComponent(i.currentSrc || i.src || '').match(/synth(\d+)/) || [])[1])).filter((n) => n >= 0));
  const lo = Math.min(...fin) - 12, hi = Math.max(...fin) + 12; // the mounted window at rest (+ about a row each way): anything else was flung past
  const wasted = all.filter((r) => r.idx < lo || r.idx > hi).length;
  const bytes = all.reduce((s, r) => s + (r.aborted ? 0 : r.bytes), 0);
  await ctx.close();
  const fr = during.frames.filter((f) => f > 0);
  return {
    frameP50: pct(fr, 0.5), frameP95: pct(fr, 0.95), frameP99: pct(fr, 0.99),
    jankPct: fr.length ? (100 * fr.filter((f) => f > 33.4).length) / fr.length : 0,
    longTasks: during.long.length, longTaskMs: during.long.reduce((a, b) => a + b, 0),
    started, wasted, mb: bytes / 1e6,
    blankDuringPct: during.blank.length ? (100 * during.blank.reduce((a, b) => a + b[0], 0)) / during.blank.length : 0,
    bareDuringPct: during.blank.length ? (100 * during.blank.reduce((a, b) => a + b[1], 0)) / during.blank.length : 0,
    blankAtStopPct: v0.total ? (100 * (v0.total - v0.done)) / v0.total : 0,
    settleMs: settleMs ?? 8000, peakDecoded: peak, flingMs: flingEnd - t0,
  };
}

const browser = await chromium.launch({ args: ['--disable-gpu-rasterization', '--num-raster-threads=1'] });
const results = {};
for (const v of VARIANTS) results[v.name] = [];
for (let r = 0; r < RUNS; r++) {
  const order = r % 2 ? [...VARIANTS].reverse() : VARIANTS;
  for (const v of order) {
    const base = await baseFor(v.dir);
    // a run that wedges the (shared, loaded) machine is dropped after 90 s instead of hanging the bench
    const res = await Promise.race([run(browser, base), new Promise((r) => setTimeout(() => r(null), 90_000))]);
    if (!res) { console.error(`run ${r + 1}/${RUNS} ${v.name}: timed out, skipped`); continue; }
    results[v.name].push(res);
    console.error(`run ${r + 1}/${RUNS} ${v.name}: p95 ${res.frameP95.toFixed(1)} ms, jank ${res.jankPct.toFixed(0)}%, long ${res.longTasks}/${res.longTaskMs.toFixed(0)} ms, req ${res.started} (wasted ${res.wasted}), ${res.mb.toFixed(1)} MB, blank during ${res.blankDuringPct.toFixed(0)}% (bare ${res.bareDuringPct.toFixed(0)}%) at stop ${res.blankAtStopPct.toFixed(0)}%, settle ${res.settleMs} ms, peak ${res.peakDecoded}`);
  }
}
await browser.close();
const med = (xs) => pct(xs, 0.5);
const summary = {};
for (const [name, rs] of Object.entries(results)) {
  summary[name] = {};
  for (const k of Object.keys(rs[0])) summary[name][k] = Number(med(rs.map((x) => x[k])).toFixed(2));
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ cpu: CPU, items: ITEMS, latencyMs: LATENCY_MS, runs: RUNS, summary, results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
process.exit(0);

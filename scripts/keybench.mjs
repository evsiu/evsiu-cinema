// Repeated, interleaved key-latency + typeahead measurements for A/B and bisection (round 6).
//   node scripts/keybench.mjs [--runs 7] [--variants "base,bisect=nokb,web=<other build>/dist/web"] [--out bench-results/keybench.json]
// The round-6 bisection flags that lived in the app (svgavatar, noavatar, prefetch5, nohint) were removed once the
// bisection was done (none of them moved the medians outside the IQR); the remaining switch, nokb, is CSS injected here.
// Each run measures, per variant, exactly what scripts/bench.mjs measures for these metrics:
//   tv.keyP95       Tizen UA, 4× CPU, --disable-gpu-rasterization --num-raster-threads=1, 200 D-pad presses on Home
//   cpu4x.keyP95    desktop, 4× CPU, 200 presses
//   tv.typeahead5k  Tizen UA, 4× CPU, keypress → suggestion painted with a 5,000-title library
//   tv.slowV50/95   round 8: Tizen UA, 4× CPU, 24 vertical D-pad presses on Home at a human 450 ms cadence (the 60 ms
//                   cadence above never lets the 250 ms-debounced backdrop crossfade run); key → next frame p50 / p95
//   tv.slowVLong    … and the share of frames > 25 ms during those presses (%)
// --metrics picks a subset (e.g. --metrics tvSlowV50,tvSlowV95,tvSlowVLong); --server <file> runs another BFF bundle.
// Variants run in a rotating order inside every repetition, so slow drift of this shared machine hits all of them.
// Reports median and IQR (p25–p75) of each metric over the runs. Needs `npm run build` first.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const RUNS = Number(args.runs ?? 7);
const VARIANTS = String(args.variants ?? 'base').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = args.out ?? 'bench-results/keybench.json';
const METRICS = String(args.metrics ?? 'tvKeyP95,cpu4xKeyP95,tvTypeahead5k,tvSlowV50,tvSlowV95,tvSlowVLong').split(',');
const SERVER = args.server ?? 'server/dist/index.js';
const PORT = Number(args.port ?? 4356);
// a variant "web=<dir>" serves another build's dist/web (e.g. the round-3 release) from a second mock BFF: the control
// for "did the machine get slower, or the app?"
const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36';
const servers = new Map();
async function baseFor(dir) {
  if (servers.has(dir)) return servers.get(dir).base;
  const port = PORT + servers.size;
  const base = `http://127.0.0.1:${port}`;
  const p = spawn('node', ['--disable-warning=ExperimentalWarning', SERVER], { env: { ...process.env, MODE: 'mock', PORT: String(port), HOST: '127.0.0.1', WEB_DIR: dir, LOG_LEVEL: 'warn' }, stdio: 'ignore' });
  servers.set(dir, { base, p });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return base;
}
process.on('exit', () => servers.forEach((x) => x.p.kill()));
const dirOf = (v) => (v.startsWith('web=') ? v.slice(4) : 'dist/web');
for (const v of VARIANTS) await baseFor(dirOf(v));

const INIT = (bis) => {
  try {
    if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
  } catch {}
  window.__evsiuBisect = bis;
  // CSS-only bisection switches (no app code): nokb = no Ken Burns on the hero
  //                                        metalayer = the poster caption on its own compositor layer
  const CSS = { nokb: '.hero-img.kenburns{animation-name:hero-in!important}', metalayer: '.poster-card .card-meta,.top10-card .card-meta{will-change:opacity}' };
  const css = bis.split(',').map((k) => CSS[k]).filter(Boolean).join('');
  if (css) document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); });
  window.__keys = [];
  window.addEventListener('keydown', () => {
    const t0 = performance.now();
    requestAnimationFrame(() => setTimeout(() => window.__keys.push(performance.now() - t0), 0));
  }, true);
};
const p95 = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] * 10) / 10;
};
const q = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};

const desktop = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const tvBrowser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-gpu-rasterization', '--num-raster-threads=1'] });

async function page(browser, tv, bis) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', ...(tv ? { userAgent: TIZEN_UA } : {}) });
  await ctx.addInitScript(INIT, bis);
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  return { ctx, p };
}

async function keys(browser, tv, bis, BASE) {
  const { ctx, p } = await page(browser, tv, bis);
  await p.goto(`${BASE}/`);
  await p.waitForFunction(() => document.querySelector('[data-testid="hero-play"][data-focused="true"]'), null, { timeout: 30_000 });
  await p.waitForTimeout(800);
  await p.evaluate(() => (window.__keys = []));
  const pattern = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'];
  for (let i = 0; i < 200; i++) {
    await p.keyboard.press(pattern[i % pattern.length]);
    await p.waitForTimeout(60);
  }
  await p.waitForTimeout(500);
  const ks = await p.evaluate(() => window.__keys);
  await ctx.close();
  return p95(ks);
}

// human-paced vertical moves: every press lands after the backdrop debounce, so each one also crossfades the page
// backdrop and slides the rows — the cost the fast cadence above hides
async function slowVertical(browser, bis, BASE) {
  const { ctx, p } = await page(browser, true, bis);
  await p.goto(`${BASE}/`);
  await p.waitForFunction(() => document.querySelector('[data-testid="hero-play"][data-focused="true"]'), null, { timeout: 30_000 });
  await p.waitForTimeout(2500);
  await p.evaluate(() => {
    window.__keys = [];
    window.__frames = [];
    let last = performance.now();
    window.__on = true;
    const tick = (t) => {
      window.__frames.push(t - last);
      last = t;
      if (window.__on) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const pattern = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'];
  for (let i = 0; i < 24; i++) {
    await p.keyboard.press(pattern[i % pattern.length]);
    await p.waitForTimeout(450);
  }
  await p.waitForTimeout(700);
  const { ks, fs } = await p.evaluate(() => ((window.__on = false), { ks: window.__keys, fs: window.__frames.slice(2) }));
  await ctx.close();
  return { p50: Math.round(q(ks, 0.5) * 10) / 10, p95: p95(ks), long: Math.round((1000 * fs.filter((x) => x > 25).length) / Math.max(1, fs.length)) / 10 };
}

async function typeahead(browser, bis, BASE) {
  const { ctx, p } = await page(browser, true, bis);
  await p.goto(`${BASE}/search?library=5000`);
  const input = p.getByTestId('search-input');
  await input.waitFor();
  await input.click();
  await p.keyboard.type('lo', { delay: 80 });
  await p.waitForTimeout(800);
  await input.fill('');
  await p.waitForTimeout(400);
  await p.keyboard.type('pape', { delay: 80 });
  await p.waitForTimeout(400);
  const t0 = await p.evaluate(() => performance.now());
  await p.keyboard.press('r');
  const t1 = await p.waitForFunction(() => (document.querySelector('[data-ta-q="paper"] .typeahead-item') ? new Promise((res) => requestAnimationFrame(() => res(performance.now()))) : false), null, { timeout: 10_000, polling: 'raf' }).then((h) => h.jsonValue());
  await ctx.close();
  return Math.round(t1 - t0);
}

const res = Object.fromEntries(VARIANTS.map((v) => [v, { tvKeyP95: [], cpu4xKeyP95: [], tvTypeahead5k: [], tvSlowV50: [], tvSlowV95: [], tvSlowVLong: [] }]));
for (let r = 0; r < RUNS; r++) {
  const order = VARIANTS.map((_, i) => VARIANTS[(i + r) % VARIANTS.length]);
  for (const v of order) {
    const bis = v.startsWith('bisect=') ? v.slice(7).replace(/\+/g, ',') : '';
    const BASE = await baseFor(dirOf(v));
    if (METRICS.includes('tvKeyP95')) res[v].tvKeyP95.push(await keys(tvBrowser, true, bis, BASE));
    if (METRICS.includes('cpu4xKeyP95')) res[v].cpu4xKeyP95.push(await keys(desktop, false, bis, BASE));
    if (METRICS.includes('tvTypeahead5k')) res[v].tvTypeahead5k.push(await typeahead(tvBrowser, bis, BASE));
    if (METRICS.some((m) => m.startsWith('tvSlowV'))) {
      const sv = await slowVertical(tvBrowser, bis, BASE);
      res[v].tvSlowV50.push(sv.p50);
      res[v].tvSlowV95.push(sv.p95);
      res[v].tvSlowVLong.push(sv.long);
    }
    console.log(`run ${r + 1}/${RUNS} ${v}: tv ${res[v].tvKeyP95.at(-1) ?? '—'} · cpu4x ${res[v].cpu4xKeyP95.at(-1) ?? '—'} · typeahead ${res[v].tvTypeahead5k.at(-1) ?? '—'} · slow-v p50/p95/long ${res[v].tvSlowV50.at(-1) ?? '—'}/${res[v].tvSlowV95.at(-1) ?? '—'}/${res[v].tvSlowVLong.at(-1) ?? '—'}%`);
  }
}
const summary = {};
for (const v of VARIANTS) {
  summary[v] = {};
  for (const [k, xs] of Object.entries(res[v])) if (xs.length) summary[v][k] = { median: q(xs, 0.5), p25: q(xs, 0.25), p75: q(xs, 0.75), runs: xs };
}
mkdirSync('bench-results', { recursive: true });
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), runs: RUNS, summary }, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(summary).map(([v, m]) => [v, Object.fromEntries(Object.entries(m).map(([k, s]) => [k, `${s.median} (${s.p25}–${s.p75})`]))])), null, 1));
// budgets on the medians (only for the shipped build, the first variant "base")
let failed = false;
if (args.budgets && summary.base) {
  const { MEDIAN_BUDGETS } = await import('./bench-budgets.mjs');
  for (const [k, b] of Object.entries(MEDIAN_BUDGETS)) {
    const m = summary.base[k]?.median;
    if (typeof m === 'number' && m > b) {
      console.log(`BUDGET FAILED: median ${k} = ${m} > ${b}`);
      failed = true;
    }
  }
  if (!failed) console.log('median budgets met');
}
await desktop.close();
await tvBrowser.close();
servers.forEach((x) => x.p.kill());
process.exit(failed ? 1 : 0);

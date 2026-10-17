// Round 9: navigation and first-load timings, interleaved against a control build (medians, because this shared
// 2-vCPU sandbox is noisy).
//   node scripts/bench-nav.mjs [--runs 5] [--variants "base,web=<other build>/dist/web"] [--profiles desktop,tv,tvfull]
//                              [--server <bff bundle>] [--out bench-results/nav.json]
// Profiles: desktop  = 1920×1080 desktop Chromium, full glass, no throttle
//           tv       = Tizen 7 UA (glass-lite by the app's own rule, WebP art), 4× CPU, one raster thread, no GPU raster
//           tvfull   = the same TV with ?glass=full (tilt, parallax, wobble, live blur)
// Per route switch (clicked / pressed exactly like a user would, timed from the input event):
//   first    → the first painted frame that shows anything of the new page (a spinner or skeleton counts)
//   content  → the first painted frame with the new page's real content (its "ready" selector, no spinner/skeleton)
//   settled  → the last DOM change / image load / animation end in <main> before 500 ms of quiet (≤ 4 s)
//   spinner  → a spinner was painted on the way (a blank flash)            cls → layout-shift sum (input included)
//   worst    → the longest frame (rAF interval) between the input and settled
// First load (cold HTTP cache): FCP, LCP, CLS, hero image painted, home interactive (Play focused), JS / CSS / font
// bytes on the wire before interactive.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const RUNS = Number(args.runs ?? 5);
const VARIANTS = String(args.variants ?? 'base').split(',').map((s) => s.trim()).filter(Boolean);
const PROFILES = String(args.profiles ?? 'desktop,tv,tvfull').split(',');
const OUT = args.out ?? 'bench-results/nav.json';
const SERVER = args.server ?? 'server/dist/index.js';
const PORT = Number(args.port ?? 4366);
const ONLY = args.only ? String(args.only).split(',') : null;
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

const INIT = () => {
  try {
    if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
    localStorage.setItem('evsiu.cinema.layout', '"tv"');
  } catch {}
  const w = window;
  w.__lcp = 0;
  w.__cls = 0;
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__lcp = e.startTime))).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__cls += e.value))).observe({ type: 'layout-shift', buffered: true });
  } catch {}
  // one measurement at a time: arm(), then the next click / key starts the clock
  w.__navArm = (ready, path) => {
    const st = { t0: 0, first: 0, content: 0, settled: 0, last: 0, spinner: false, cls: 0, worst: 0, done: false };
    w.__nav = st;
    const main = () => document.getElementById('main') ?? document.body;
    const post = (f) => requestAnimationFrame(() => setTimeout(f, 0)); // lands right after the frame paints
    const start = () => {
      if (st.t0) return;
      st.t0 = performance.now();
      st.last = st.t0;
      const before = location.pathname + location.search;
      const mo = new MutationObserver(() => (st.last = performance.now()));
      mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true, attributeFilter: ['class', 'src', 'style', 'data-focused'] });
      const bump = (e) => {
        const t = e.target;
        if (t && t.nodeType === 1 && t.closest && t.closest('#main, .page-backdrop, .flip-ghost')) st.last = performance.now();
      };
      document.addEventListener('load', bump, true);
      document.addEventListener('animationend', bump, true);
      document.addEventListener('transitionend', bump, true);
      let po;
      try {
        po = new PerformanceObserver((l) => l.getEntries().forEach((e) => (st.cls += e.value)));
        po.observe({ type: 'layout-shift' });
      } catch {}
      let prev = performance.now();
      const tick = (now) => {
        st.worst = Math.max(st.worst, now - prev);
        prev = now;
        const at = location.pathname + location.search;
        const moved = path ? new RegExp(path).test(at) : at !== before;
        const m = main();
        const spin = !!m.querySelector('.spinner, .skeleton');
        if (moved && spin) st.spinner = true;
        if (moved && !st.first && m.childElementCount) {
          st.first = -1;
          post(() => (st.first = performance.now()));
        }
        if (moved && !st.content && !spin && document.querySelector(ready)) {
          st.content = -1;
          post(() => (st.content = performance.now()));
        }
        const quiet = now - st.last;
        if ((st.content > 0 && quiet > 500) || now - st.t0 > 6000) {
          st.settled = st.last;
          st.done = true;
          mo.disconnect();
          po?.disconnect();
          document.removeEventListener('load', bump, true);
          document.removeEventListener('animationend', bump, true);
          document.removeEventListener('transitionend', bump, true);
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    window.addEventListener('keydown', start, { capture: true, once: true });
    window.addEventListener('click', start, { capture: true, once: true });
    st.start = start;
  };
};

const q = (xs, p) => {
  const s = xs.filter((x) => typeof x === 'number' && isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};

async function newPage(browser, prof, base) {
  const tv = prof !== 'desktop';
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', ...(tv ? { userAgent: TIZEN_UA } : {}) });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache');
  if (tv) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const query = prof === 'tvfull' ? '?glass=full' : prof === 'desktop' ? '?glass=full' : '';
  return { ctx, page, cdp, query, base };
}

// a route switch: arm, trigger like a user (click on the element / key press), wait for the result
async function step(page, name, ready, trigger, path, prep) {
  if (prep) await prep();
  await page.evaluate(({ ready, path }) => window.__navArm(ready, path), { ready, path });
  await trigger();
  try {
    await page.waitForFunction(() => window.__nav.done, null, { timeout: 12_000, polling: 100 });
  } catch {
    return { name, failed: true };
  }
  const r = await page.evaluate(() => window.__nav);
  return { name, first: r.first > 0 ? r.first - r.t0 : null, content: r.content > 0 ? r.content - r.t0 : null, settled: r.settled - r.t0, spinner: r.spinner, cls: Math.round(r.cls * 1000) / 1000, worst: Math.round(r.worst) };
}
const click = (page, sel) => () => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) throw new Error(`no ${s}`);
  window.__nav.start();
  el.click();
}, sel);
const key = (page, k) => () => page.keyboard.press(k);

async function journey(browser, prof, base) {
  const { ctx, page, cdp, query } = await newPage(browser, prof, base);
  const out = {};
  // ---- first load
  const t0 = Date.now();
  await page.goto(`${base}/${query}`);
  await page.waitForFunction(() => document.querySelector('[data-testid="hero-play"][data-focused="true"]'), null, { timeout: 30_000, polling: 'raf' });
  const fl = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    const res = performance.getEntriesByType('resource');
    const by = (re) => Math.round(res.filter((r) => re.test(r.name)).reduce((n, r) => n + (r.transferSize || r.encodedBodySize || 0), 0) / 1024);
    const hero = document.querySelector('.hero-img.in');
    return { fcp, interactive: performance.now(), jsKB: by(/\.js(\?|$)/), cssKB: by(/\.css(\?|$)/), fontKB: by(/\.woff2?(\?|$)/), heroDone: hero && hero.tagName === 'IMG' ? hero.complete : null, dom: nav ? nav.domContentLoadedEventEnd : null };
  });
  await page.waitForTimeout(2500);
  const late = await page.evaluate(() => ({ lcp: window.__lcp, cls: window.__cls }));
  out.load = { fcp: fl.fcp, lcp: late.lcp, cls: Math.round(late.cls * 1000) / 1000, interactive: Math.round(fl.interactive), dcl: fl.dom && Math.round(fl.dom), jsKB: fl.jsKB, cssKB: fl.cssKB, fontKB: fl.fontKB };
  void t0;
  // let the idle prefetch run (main.tsx: 2.5 s + idle)
  await page.waitForTimeout(2500);
  const steps = [
    ['movies', '[data-testid="page-movie"] .row', click(page, '[data-testid="sb-movies"]'), '^/movies'],
    ['shows', '[data-testid="page-show"] .row', click(page, '[data-testid="sb-shows"]'), '^/shows'],
    ['sports', '[data-testid="sports-page"]', click(page, '[data-testid="sb-sports"]'), '^/sports'],
    ['live', '[data-testid="live-page"]', click(page, '[data-testid="sb-live"]'), '^/live'],
    ['mylist', '[data-testid="mylist-page"]', click(page, '[data-testid="sb-mylist"]'), '^/mylist'],
    ['search', '[data-testid="search-page"] [data-testid="search-input"]', click(page, '[data-testid="sb-search"]'), '^/search'],
    ['settings', '[data-testid="settings-page"]', click(page, '[data-testid="sb-settings"]'), '^/settings'],
    ['service', '[data-testid="service-page"]', click(page, '[data-testid="sb-service-netflix"]'), '^/service/'],
    ['home', '[data-testid="home"] .row', click(page, '[data-testid="sb-home"]'), '^/$'],
    ['movies-again', '[data-testid="page-movie"] .row', click(page, '[data-testid="sb-movies"]'), '^/movies'],
    ['home-again', '[data-testid="home"] .row', click(page, '[data-testid="sb-home"]'), '^/$'],
    ['title', '[data-testid="title-page"] [data-testid="title-play"]', click(page, '.rows .top10-card, .rows .poster-card'), '^/title/'],
    ['back-to-home', '[data-testid="home"] .row', key(page, 'Escape'), '^/$'],
    ['title-cast', '[data-testid="title-page"] [data-testid="title-play"]', click(page, '#main [data-testid^="card-m-"]'), '^/title/', async () => {
      await page.evaluate(() => document.querySelector('[data-testid="sb-mylist"]').click());
      await page.waitForSelector('#main [data-testid^="card-m-"]');
      await page.waitForTimeout(600);
    }],
    ['person', '[data-testid="person-page"] .card', click(page, '.cast-track .person-card'), '^/person/', () => page.waitForTimeout(600)],
    ['back-to-title', '[data-testid="title-page"] [data-testid="title-play"]', key(page, 'Escape'), '^/title/'],
    ['back-to-list', '[data-testid="mylist-page"] .card', key(page, 'Escape'), '^/mylist'],
    ['browse', '[data-testid="browse-page"] .card', click(page, '[data-testid="browse-all"]'), '^/browse', async () => {
      await page.evaluate(() => document.querySelector('[data-testid="sb-movies"]').click());
      await page.waitForSelector('[data-testid="browse-all"]');
      await page.waitForTimeout(600);
    }],
    ['back-from-browse', '[data-testid="page-movie"] .row', key(page, 'Escape'), '^/movies'],
    ['player-open', '[data-testid="player"]', click(page, '[data-testid="hero-play"]'), '^/play/', async () => {
      await page.evaluate(() => document.querySelector('[data-testid="sb-home"]').click());
      await page.waitForSelector('[data-testid="hero-play"]');
      await page.waitForTimeout(800);
    }],
    ['player-close', '[data-testid="home"] .row', key(page, 'Escape'), '^/$', () => page.waitForTimeout(1500)],
    ['profiles', '.profiles-page [data-testid="profile-guest"]', click(page, '[data-testid="sb-profile"]'), '^/profiles'],
    ['profile-pick', '[data-testid="home"] .row', click(page, '[data-testid="profile-guest"]'), '^/$'],
  ];
  for (const [name, ready, trigger, path, prep] of steps) {
    if (ONLY && !ONLY.includes(name)) continue;
    let r;
    try {
      r = await step(page, name, ready, trigger, path, prep);
    } catch (e) {
      r = { name, failed: true, err: String(e).slice(0, 120) };
    }
    out[name] = r;
    await page.waitForTimeout(250);
  }
  await ctx.close();
  void cdp;
  return out;
}

const desktop = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const tvBrowser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-gpu-rasterization', '--num-raster-threads=1'] });
for (const v of VARIANTS) await baseFor(dirOf(v));

const raw = {};
for (let r = 0; r < RUNS; r++) {
  for (const prof of PROFILES) {
    const order = VARIANTS.map((_, i) => VARIANTS[(i + r) % VARIANTS.length]);
    for (const v of order) {
      const res = await journey(prof === 'desktop' ? desktop : tvBrowser, prof, await baseFor(dirOf(v)));
      const bucket = ((raw[prof] ??= {})[v] ??= {});
      for (const [k, x] of Object.entries(res)) (bucket[k] ??= []).push(x);
      const brief = Object.entries(res).filter(([k]) => k !== 'load').map(([k, x]) => `${k} ${x.failed ? 'FAIL' : Math.round(x.content ?? -1)}`).join(' · ');
      console.log(`run ${r + 1}/${RUNS} ${prof} ${v}: load fcp ${Math.round(res.load.fcp)} lcp ${Math.round(res.load.lcp)} int ${res.load.interactive} cls ${res.load.cls} js ${res.load.jsKB} KB | ${brief}`);
    }
  }
}
const summary = {};
for (const [prof, vs] of Object.entries(raw)) {
  for (const [v, steps] of Object.entries(vs)) {
    const s = ((summary[prof] ??= {})[v] = {});
    for (const [k, xs] of Object.entries(steps)) {
      const ok = xs.filter((x) => !x.failed);
      const fields = k === 'load' ? ['fcp', 'lcp', 'cls', 'interactive', 'jsKB', 'cssKB', 'fontKB'] : ['first', 'content', 'settled', 'cls', 'worst'];
      s[k] = { n: ok.length, failed: xs.length - ok.length };
      for (const f of fields) s[k][f] = q(ok.map((x) => x[f]), 0.5);
      if (k !== 'load') s[k].spinner = ok.filter((x) => x.spinner).length;
    }
  }
}
mkdirSync('bench-results', { recursive: true });
writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), runs: RUNS, variants: VARIANTS, summary, raw }, null, 1));
for (const [prof, vs] of Object.entries(summary)) {
  console.log(`\n== ${prof}`);
  const names = Object.keys(Object.values(vs)[0]);
  for (const k of names) {
    const cells = VARIANTS.map((v) => {
      const s = vs[v]?.[k];
      if (!s) return '—';
      if (k === 'load') return `fcp ${Math.round(s.fcp)} lcp ${Math.round(s.lcp)} int ${Math.round(s.interactive)} cls ${s.cls} js ${s.jsKB}K`;
      return `${s.first == null ? '—' : Math.round(s.first)}/${s.content == null ? '—' : Math.round(s.content)}/${Math.round(s.settled ?? -1)} spin ${s.spinner}/${s.n} cls ${s.cls} worst ${s.worst}${s.failed ? ` FAIL ${s.failed}` : ''}`;
    });
    console.log(`${k.padEnd(16)} ${cells.join('  |  ')}`);
  }
}
await desktop.close();
await tvBrowser.close();
servers.forEach((x) => x.p.kill());
process.exit(0);

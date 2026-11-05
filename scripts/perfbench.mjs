// Client load-performance bench (batch 9). Real Chromium + CDP CPU / network throttling against a running BFF.
//   node scripts/perfbench.mjs --base http://127.0.0.1:5419 --out bench-results/perf-before.json [--live] [--profiles tv,phone,desktop] [--routes home,movies] [--runs 1]
// --live: sign in through the API (profile Edison, pin 1234 - the live-fake stack) and seed the SPA's localStorage session.
// Per run (fresh context = cold HTTP cache): LCP, first picture painted, all in-viewport pictures loaded, first focusable tile,
// CLS, long tasks (count / total ms), image decode time (trace 'Decode Image'), requests and encoded bytes by type.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const BASE = args.base ?? 'http://127.0.0.1:5419';
const OUT = args.out ?? 'bench-results/perf-latest.json';
const RUNS = Number(args.runs ?? 1);
const exe = ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].find((p) => existsSync(p));

// device x network profiles (CPU rate, link). Fire TV Wi-Fi ~20 Mbps / 60 ms; phone slow 4G ~4 Mbps / 100 ms; desktop LAN.
const PROFILES = {
  tv: { viewport: { width: 1920, height: 1080 }, dpr: 1, cpu: 6, net: { down: (20 * 1e6) / 8, up: (10 * 1e6) / 8, latency: 60 }, ua: 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.126 Mobile Safari/537.36', layout: 'tv' },
  phone: { viewport: { width: 390, height: 844 }, dpr: 3, cpu: 4, net: { down: (4 * 1e6) / 8, up: (1e6) / 8, latency: 100 }, mobile: true, layout: 'web' },
  desktop: { viewport: { width: 1920, height: 1080 }, dpr: 1, cpu: 1, net: null, layout: 'web' },
};
const ROUTES = {
  home: '/',
  movies: '/movies',
  shows: '/shows',
  title: '/title/show/tmdb-tv-900101',
  live: '/live',
  browse: '/browse',
  search: '/search',
  settings: '/settings',
  sports: '/sports',
  league: '/sports/league/nba',
  game: `/sports/game/nba/nba-${new Date(Date.now() - 5 * 3600_000 - 86400_000).toISOString().slice(0, 10)}-0`,
  team: '/sports/team/nba/1',
  player: '/sports/player/nba/1',
};
const wantProfiles = String(args.profiles ?? 'tv,phone,desktop').split(',');
const wantRoutes = String(args.routes ?? Object.keys(ROUTES).join(',')).split(',');

const INIT = `(() => {
  const m = (window.__m = { lcp: 0, lcpEl: '', cls: 0, lt: [], firstImg: null, firstCardImg: null, visDone: null, visTotal: 0, firstTile: null, t0: performance.now() });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { if (e.element && e.element.tagName === 'VIDEO') { m.lcpVideo = e.startTime; continue; } m.lcp = e.startTime; m.lcpEl = (e.element && (e.element.tagName + '.' + String(e.element.className).slice(0, 40))) || ''; } }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) m.lt.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch {}
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height > 2500 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth; };
  let stable = 0, last = 0;
  const tick = () => {
    const now = performance.now();
    const imgs = [...document.images];
    for (const im of imgs) if (im.complete && im.naturalWidth > 1 && inView(im)) {
      if (m.firstImg == null) m.firstImg = now;
      if (m.firstCardImg == null && im.closest('.card')) m.firstCardImg = now;
    }
    if (m.firstTile == null && [...document.querySelectorAll('.card')].some((c) => !c.closest('.catalog-skeleton, .skeleton'))) m.firstTile = now;
    const vis = imgs.filter(inView);
    const done = vis.filter((im) => im.complete);
    m.visTotal = vis.length;
    if (vis.length && done.length === vis.length) { if (!stable) stable = now; if (now - stable > 400 && m.visDone == null) m.visDone = stable; } else stable = 0;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

async function seedSession(BASE) {
  const r = await fetch(BASE + '/api/profiles').then((x) => x.json());
  const p = r.find((x) => x.name === 'Edison') ?? r[0];
  const login = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId: p.id, pin: '1234' }) }).then((x) => x.json());
  return login;
}

async function resolveDynamic(browser, prof, key) {
  // game/team/player ids come from the sports page's own links
  const ctx = await browser.newContext({ viewport: prof.viewport });
  const page = await ctx.newPage();
  if (args.live) {
    const s = await seedSession(BASE);
    await page.addInitScript(([sess, profile]) => { localStorage.setItem('evsiu.cinema.live.session', JSON.stringify(sess)); localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify(profile)); }, [s.session, s.profile]);
  }
  await page.goto(BASE + '/sports', { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  const href = await page.evaluate((k) => document.querySelector(`a[href*="/sports/${k}/"]`)?.getAttribute('href') ?? null, key);
  await ctx.close();
  return href;
}

async function cpuTotals(bs) {
  try { const { processInfo } = await bs.send('SystemInfo.getProcessInfo'); const sum = (t) => processInfo.filter((p) => !t || p.type === t).reduce((a, p) => a + p.cpuTime, 0); return { all: sum(), renderer: sum('renderer'), gpu: sum('gpu'), browser: sum('browser') }; } catch { return null; }
}
async function one(browser, prof, route, path, warm = false, base = BASE) {
  const BASE = base;
  const ctx = await browser.newContext({ viewport: prof.viewport, deviceScaleFactor: prof.dpr, isMobile: !!prof.mobile, hasTouch: !!prof.mobile, userAgent: prof.ua, serviceWorkers: 'block' });
  const live = args.live ? await seedSession(BASE) : null;
  await ctx.addInitScript(([layout, sess, profile]) => { try { localStorage.setItem('evsiu.cinema.layout', JSON.stringify(layout)); if (sess && !localStorage.getItem('evsiu.cinema.live.session')) { localStorage.setItem('evsiu.cinema.live.session', JSON.stringify(sess)); localStorage.setItem('evsiu.cinema.live.profile', JSON.stringify(profile)); } } catch {} }, [prof.layout, live?.session ?? null, live?.profile ?? null]);
  if (!live) {
    // MockSource keeps the chosen profile in localStorage: sign in once through the UI (unthrottled), then measure
    const pre = await ctx.newPage();
    await pre.goto(BASE + '/profiles', { waitUntil: 'load' });
    await pre.getByTestId('profile-edison').click();
    if (await pre.getByTestId('pin-password').count()) { await pre.getByTestId('pin-password').fill('1234'); await pre.getByTestId('pin-password-go').click(); }
    await pre.getByTestId('home').waitFor({ timeout: 15000 });
    await pre.close();
  }
  if (warm) {
    // a previous visit (unthrottled, cache on): fills the HTTP cache, the page cache in localStorage and the BFF's variants
    const pre = await ctx.newPage();
    await pre.goto(BASE + path, { waitUntil: 'load' });
    await pre.waitForTimeout(5000);
    await pre.close();
  }
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.addInitScript(INIT);
  const reqs = new Map();
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: !warm });
  cdp.on('Network.requestWillBeSent', (e) => reqs.set(e.requestId, { url: e.request.url, type: e.type, bytes: 0, t: e.timestamp }));
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.done = e.timestamp; } });
  cdp.on('Network.responseReceived', (e) => { const r = reqs.get(e.requestId); if (r) { r.status = e.response.status; r.mime = e.response.mimeType; r.enc = e.response.headers['content-encoding'] ?? ''; r.cc = e.response.headers['cache-control'] ?? ''; } });
  if (prof.net) await cdp.send('Network.emulateNetworkConditions', { offline: false, downloadThroughput: prof.net.down, uploadThroughput: prof.net.up, latency: prof.net.latency });
  if (prof.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'] });
  const bs = await browser.newBrowserCDPSession();
  const cpu0 = await cpuTotals(bs);
  const t0 = Date.now();
  await page.goto(BASE + path, { waitUntil: 'commit' });
  // settle: no new request for 1.5 s (capped at 25 s)
  let lastN = -1, quiet = 0;
  for (let i = 0; i < 100; i++) {
    await page.waitForTimeout(250);
    const n = reqs.size + [...reqs.values()].filter((r) => !r.done).length * 1000;
    if (n === lastN) quiet += 250; else quiet = 0;
    lastN = n;
    if (quiet >= 1500 && i > 6) break;
  }
  const m = await page.evaluate(() => {
    const x = window.__m || {};
    const nav = performance.getEntriesByType('navigation')[0];
    return { ...x, lt: undefined, ltN: (x.lt || []).length, ltMs: (x.lt || []).reduce((a, b) => a + b, 0), dcl: nav ? nav.domContentLoadedEventEnd : null, load: nav ? nav.loadEventEnd : null, imgsTotal: document.images.length, imgsDecoded: [...document.images].filter((i) => i.complete && i.naturalWidth > 0).length, natPx: [...document.images].reduce((a, i) => a + (i.complete ? i.naturalWidth * i.naturalHeight : 0), 0) };
  });
  const cpu1 = await cpuTotals(bs);
  const tbuf = await browser.stopTracing();
  let decodeMs = 0, decodeN = 0;
  try {
    const ev = JSON.parse(tbuf.toString()).traceEvents ?? [];
    for (const e of ev) if (e.ph === 'X' && (e.name === 'Decode Image' || e.name === 'ImageDecodeTask' || e.name === 'Decode LazyPixelRef') ) { decodeMs += (e.dur ?? 0) / 1000; decodeN++; }
  } catch {}
  const byType = {};
  let total = 0;
  for (const r of reqs.values()) {
    const t = r.type || 'Other';
    const b = (byType[t] ??= { n: 0, kb: 0 });
    b.n++;
    b.kb += (r.bytes || 0) / 1024;
    total += r.bytes || 0;
  }
  for (const b of Object.values(byType)) b.kb = Math.round(b.kb * 10) / 10;
  const imgs = [...reqs.values()].filter((r) => r.type === 'Image' && r.url.includes('/api/img'));
  const mime = {};
  for (const r of imgs) mime[r.mime ?? '?'] = (mime[r.mime ?? '?'] ?? 0) + 1;
  const res = {
    route, profile: Object.keys(PROFILES).find((k) => PROFILES[k] === prof), path,
    warm, lcp: Math.round(m.lcp), lcpVideo: m.lcpVideo ? Math.round(m.lcpVideo) : null, lcpEl: m.lcpEl, firstImg: m.firstImg == null ? null : Math.round(m.firstImg), firstCardImg: m.firstCardImg == null ? null : Math.round(m.firstCardImg),
    visDone: m.visDone == null ? null : Math.round(m.visDone), visImgs: m.visTotal, firstTile: m.firstTile == null ? null : Math.round(m.firstTile),
    cls: Math.round(m.cls * 1000) / 1000, longTasks: m.ltN, longMs: Math.round(m.ltMs), decodeMs: Math.round(decodeMs), decodeN,
    dcl: Math.round(m.dcl ?? 0), requests: reqs.size, totalKB: Math.round(total / 1024), byType, imgReqs: imgs.length, imgMime: mime, imgsTotal: m.imgsTotal, naturalMPx: Math.round(m.natPx / 1e5) / 10,
    wallMs: Date.now() - t0,
    cpuMs: cpu0 && cpu1 ? Math.round((cpu1.all - cpu0.all) * 1000) : null, cpuRenderMs: cpu0 && cpu1 ? Math.round((cpu1.renderer - cpu0.renderer) * 1000) : null,
  };
  await ctx.close();
  return res;
}

const browser = await chromium.launch({ executablePath: exe, args: ['--autoplay-policy=no-user-gesture-required'] });
const results = [];
const visits = String(args.visits ?? 'cold').split(',');
const bases = String(args.bases ?? BASE).split(',');
for (const pk of wantProfiles) {
  const prof = PROFILES[pk];
  const dyn = {};
  for (const rk of wantRoutes) {
    let path = ROUTES[rk];
    if (path?.startsWith('@')) {
      const key = path.slice(1);
      dyn[key] ??= await resolveDynamic(browser, PROFILES.desktop, key);
      path = dyn[key];
      if (!path) { console.log(`skip ${pk}/${rk}: no ${key} link on /sports`); continue; }
    }
    for (const vis of visits) for (let i = 0; i < RUNS; i++) for (const bs of bases) {
      try {
        const r = await one(browser, prof, rk, path, vis === 'warm', bs);
        r.base = bs;
        results.push(r);
        console.log(`${pk.padEnd(7)} ${rk.padEnd(8)} ${r.warm ? 'warm' : 'cold'} ${bs.slice(-4)} cpu ${r.cpuMs} lcp ${String(r.lcp).padStart(5)} img1 ${String(r.firstImg).padStart(5)} visDone ${String(r.visDone).padStart(5)} tile ${String(r.firstTile).padStart(5)} cls ${r.cls} lt ${r.longTasks}/${r.longMs}ms dec ${r.decodeMs}ms req ${r.requests} ${r.totalKB}KB imgs ${r.imgReqs} ${JSON.stringify(r.imgMime)}`);
      } catch (e) {
        console.log(`${pk} ${rk} FAILED ${e.message.slice(0, 120)}`);
      }
    }
  }
}
await browser.close();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 1));

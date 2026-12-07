// Fire TV performance audit (docs/notes/firetv-perf-2026-11-06.md). Headless Chromium, TV layout at 1920x1080, CPU throttled.
//   node scripts/tvperf.mjs --base http://127.0.0.1:5783 [--rate 4] [--label after] [--out file.json] [--only home,title,prepare,live,player] [--inventory]
// Per scenario: requestAnimationFrame gap p50/p95/p99 and the share of gaps over 25 ms, long tasks, and the CDP Performance deltas
// (layout / style recalc counts and durations, script and task time). --inventory also lists what runs on a TV page: running CSS
// animations, backdrop-filter / filter / mix-blend-mode / will-change elements, DOM node count.
// These are headless numbers on a loaded x86 box (software GL). They rank changes against each other; they are NOT Fire Stick numbers.
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]] : null)).filter(Boolean));
const BASE = args.base ?? 'http://127.0.0.1:5783';
const RATE = Number(args.rate ?? 4);
const ONLY = String(args.only ?? 'home,title,prepare,live,player').split(',');
const UA = 'Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.127 Mobile Safari/537.36 evsiuCinemaTV/0.16';
const DPR = Number(args.dpr ?? 1);

const INIT = (extraCss) => {
  if (extraCss) document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = extraCss; document.head.appendChild(st); });
  try {
    if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"');
  } catch {}
  document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('native-tv'));
  window.__gaps = [];
  window.__long = 0;
  window.__rec = false;
  let last = 0;
  const tick = (t) => {
    if (window.__rec && last) window.__gaps.push(t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((l) => {
      if (window.__rec) window.__long += l.getEntries().length;
    }).observe({ entryTypes: ['longtask'] });
  } catch {}
};

const q = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))] * 10) / 10;
};

async function open(browser, url) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: DPR, serviceWorkers: 'block', userAgent: UA });
  await ctx.addInitScript(INIT, args.css && args.css !== true ? String(args.css) : '');
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
  await p.goto(`${BASE}${url}${url.includes('?') ? '&' : '?'}layout=tv`, { timeout: 120_000 });
  return { ctx, p, cdp };
}
const metrics = async (cdp) => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

async function measure(browser, name, url, ready, act) {
  const { ctx, p, cdp } = await open(browser, url);
  try {
    await p.waitForSelector(ready, { timeout: 90_000 });
  } catch (e) {
    console.error(`[${name}] ready selector ${ready} not found`);
  }
  await p.waitForTimeout(2500);
  const inv = args.inventory ? await inventory(p) : null;
  const m0 = await metrics(cdp);
  await p.evaluate(() => {
    window.__gaps = [];
    window.__long = 0;
    window.__rec = true;
  });
  await act(p);
  const { gaps, long } = await p.evaluate(() => ((window.__rec = false), { gaps: window.__gaps.slice(), long: window.__long }));
  const m1 = await metrics(cdp);
  const d = (k) => Math.round(((m1[k] ?? 0) - (m0[k] ?? 0)) * (k.endsWith('Duration') ? 1000 : 1));
  const fx = await p.evaluate(() => document.documentElement.dataset.fx + '/' + (document.documentElement.dataset.glass ?? ''));
  await ctx.close();
  return {
    name,
    fx,
    frames: gaps.length,
    p50: q(gaps, 0.5),
    p95: q(gaps, 0.95),
    p99: q(gaps, 0.99),
    over25: Math.round((1000 * gaps.filter((x) => x > 25).length) / Math.max(1, gaps.length)) / 10,
    long,
    layouts: d('LayoutCount'),
    recalcs: d('RecalcStyleCount'),
    layoutMs: d('LayoutDuration'),
    scriptMs: d('ScriptDuration'),
    taskMs: d('TaskDuration'),
    ...(inv ? { inv } : {}),
  };
}

async function inventory(p) {
  return p.evaluate(() => {
    const out = { nodes: document.getElementsByTagName('*').length, anims: [], backdrop: 0, filter: [], blend: 0, willChange: [], canvases: [], bigShadowAnim: 0 };
    for (const a of document.getAnimations()) {
      const t = a.effect?.target;
      const timing = a.effect?.getComputedTiming?.();
      const r = t?.getBoundingClientRect?.();
      if (a.playState !== 'running') continue;
      out.anims.push(`${(t?.className?.baseVal ?? t?.className ?? t?.tagName ?? '').toString().slice(0, 40)} ${a.animationName ?? a.transitionProperty ?? ''} ${timing?.iterations === Infinity ? 'inf' : timing?.iterations} ${r ? Math.round(r.width) + 'x' + Math.round(r.height) : ''}`);
    }
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (cs.backdropFilter && cs.backdropFilter !== 'none') out.backdrop++;
      if (cs.filter && cs.filter !== 'none') out.filter.push(`${(el.className?.baseVal ?? el.className ?? el.tagName).toString().slice(0, 30)}:${cs.filter.slice(0, 30)}`);
      if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') out.blend++;
      if (cs.willChange && cs.willChange !== 'auto') out.willChange.push((el.className?.baseVal ?? el.className ?? el.tagName).toString().slice(0, 30) + ':' + cs.willChange);
    }
    for (const c of document.querySelectorAll('canvas')) out.canvases.push(`${c.width}x${c.height} css ${Math.round(c.getBoundingClientRect().width)}`);
    return out;
  });
}

const press = async (p, keys, gap) => {
  for (const k of keys) {
    await p.keyboard.press(k);
    await p.waitForTimeout(gap);
  }
};
const SCEN = {
  home: ['/', '[data-testid="hero-play"][data-focused="true"]', async (p) => {
    const pat = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowUp'];
    for (let r = 0; r < 3; r++) await press(p, pat, 180);
    await p.waitForTimeout(800);
  }],
  title: ['/title/movie/m-glasshouse', '[data-testid="title-play"]', async (p) => {
    await press(p, ['ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown'], 300);
    await p.waitForTimeout(1500);
  }],
  prepare: ['/play/m-tangram?mockSpeed=0.4', '[data-testid="prepare"]', async (p) => {
    await p.waitForTimeout(8000);
  }],
  live: ['/live', '.page', async (p) => {
    await press(p, ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowUp'], 300);
    await p.waitForTimeout(1500);
  }],
  player: ['/play/m-glasshouse?restart=1', '[data-testid="player"]', async (p) => {
    await p.keyboard.press('Enter');
    await p.waitForTimeout(500);
    await press(p, ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowUp'], 400);
    await p.waitForTimeout(2000);
  }],
};

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--disable-gpu-rasterization', '--num-raster-threads=1'] });
const rows = [];
for (const k of ONLY) {
  if (!SCEN[k]) continue;
  let r;
  try {
    r = await measure(browser, k, ...SCEN[k]);
  } catch (e) {
    console.error(`[${k}] failed: ${String(e).slice(0, 200)}`);
    continue;
  }
  rows.push(r);
  console.log(JSON.stringify(r));
}
await browser.close();
console.log('\nscenario | fx/glass | frames | p50 | p95 | p99 | >25ms% | longtasks | layouts | recalcs | layoutMs | scriptMs | taskMs');
for (const r of rows) console.log([r.name, r.fx, r.frames, r.p50, r.p95, r.p99, r.over25, r.long, r.layouts, r.recalcs, r.layoutMs, r.scriptMs, r.taskMs].join(' | '));
if (args.out) writeFileSync(args.out, JSON.stringify({ label: args.label ?? '', rate: RATE, dpr: DPR, rows }, null, 1));

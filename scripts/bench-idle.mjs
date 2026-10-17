// Round 9: idle cost bisection — frame rate (rAF) and browser CPU time per second (all processes, so software
// compositing counts) on Home with a focused row card, full glass, desktop and TV (Tizen UA, 4x CPU) profiles, with CSS
// switches injected per variant. node scripts/bench-idle.mjs <base url of a mock BFF>
import { chromium } from '@playwright/test';
const BASE = process.argv[2] ?? 'http://127.0.0.1:4390';
const TIZEN_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) 94.0.4606.31/7.0 TV Safari/537.36';
const V = {
  none: '',
  nobreathe: '.fx-breathe{animation:none!important}',
  nobackdrop: '.page-backdrop{display:none!important}',
  nobreathe_nobackdrop: '.fx-breathe{animation:none!important}.page-backdrop{display:none!important}',
  noblur: '*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}',
  nokb: '.hero-img.kenburns{animation:none!important}',
};
const desk = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const tvb = await chromium.launch({ args: ['--disable-gpu-rasterization', '--num-raster-threads=1'] });
async function run(tv, css) {
  const b = tv ? tvb : desk;
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, ...(tv ? { userAgent: TIZEN_UA } : {}) });
  await ctx.addInitScript((css) => { localStorage.setItem('evsiu.cinema.profile', '"u-guest"'); localStorage.setItem('evsiu.cinema.layout', '"tv"'); if (css) document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s); }); }, css);
  const p = await ctx.newPage();
  if (tv) { const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); }
  await p.goto(BASE + '/?glass=full');
  await p.waitForSelector('[data-testid="hero-play"][data-focused="true"]');
  await p.waitForTimeout(1500);
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(500); await p.keyboard.press('ArrowDown');
  await p.waitForTimeout(3000);
  const bcdp = await b.newBrowserCDPSession();
  const cpu = async () => (await bcdp.send('SystemInfo.getProcessInfo')).processInfo.reduce((n, x) => n + x.cpuTime, 0);
  const c0 = await cpu();
  const fps0 = await p.evaluate(() => new Promise((res) => { const ts = []; const f = (t) => { ts.push(t); if (t - ts[0] < 2000) requestAnimationFrame(f); else res(Math.round((ts.length - 1) / ((t - ts[0]) / 1000) * 10) / 10); }; requestAnimationFrame(f); }));
  const c1 = await cpu();
  await ctx.close();
  return `${fps0}fps/${Math.round((c1 - c0) * 1000 / 2)}ms-cpu-per-s`;
}
const out = {};
for (let r = 0; r < 3; r++) for (const tv of [false, true]) for (const [k, css] of Object.entries(V)) { const f = await run(tv, css); (out[(tv ? 'tv ' : 'desk ') + k] ??= []).push(f); }
for (const [k, xs] of Object.entries(out)) console.log(k.padEnd(28), xs.join('  '));
await desk.close(); await tvb.close();

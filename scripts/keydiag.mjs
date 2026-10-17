// diagnostic: per-key latency breakdown under CPU throttle (not part of the bench)
import { chromium } from '@playwright/test';
const URL = process.env.URL ?? 'http://127.0.0.1:4340';
const rate = Number(process.env.RATE ?? 4);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
await ctx.addInitScript(() => {
  try { if (!localStorage.getItem('evsiu.cinema.profile')) localStorage.setItem('evsiu.cinema.profile', '"u-guest"'); } catch {}
  window.__k = [];
  window.addEventListener('keydown', (e) => {
    const t0 = performance.now();
    requestAnimationFrame(() => setTimeout(() => window.__k.push([e.key, performance.now() - t0, document.activeElement?.closest('[data-row]')?.dataset.testid ?? '']), 0));
  }, true);
});
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate });
await page.goto(URL + '/');
await page.waitForSelector('[data-testid="hero-play"][data-focused="true"]');
if (process.env.LITE) await page.evaluate(() => document.documentElement.classList.add('glass-lite'));
await page.waitForTimeout(800);
if (process.env.TRACE) await browser.startTracing(page, { path: process.env.TRACE, screenshots: false });
if (process.env.PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
const pattern = process.env.PATTERN === 'noop' ? ['Shift'] : process.env.PATTERN === 'ud' ? ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'] : ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'];
for (let i = 0; i < Number(process.env.N ?? 100); i++) { await page.keyboard.press(pattern[i % pattern.length]); await page.waitForTimeout(60); }
await page.waitForTimeout(500);
if (process.env.TRACE) await browser.stopTracing();
if (process.env.PROFILE) {
  const { profile } = await cdp.send('Profiler.stop');
  const self = new Map();
  const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const hits = new Map();
  profile.samples.forEach((id, i) => hits.set(id, (hits.get(id) ?? 0) + (dt[i] ?? 0)));
  for (const [id, us] of hits) { const n = byId.get(id); const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber}:${n.callFrame.columnNumber}`; self.set(k, (self.get(k) ?? 0) + us); }
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${(v / 1000).toFixed(1)}ms ${k}`).join('\n'));
}
const k = await page.evaluate(() => window.__k);
const by = {};
for (const [key, ms] of k) (by[key] ??= []).push(ms);
for (const [key, xs] of Object.entries(by)) { xs.sort((a, b) => a - b); console.log(key, 'n', xs.length, 'p50', xs[Math.floor(xs.length / 2)].toFixed(1), 'p95', xs[Math.floor(xs.length * 0.95)].toFixed(1), 'max', xs.at(-1).toFixed(1)); }
const all = k.map((x) => x[1]).sort((a, b) => a - b); console.log('ALL p50', all[Math.floor(all.length / 2)].toFixed(1), 'p95', all[Math.floor(all.length * 0.95)].toFixed(1));
if (process.env.VERBOSE) console.log(k.filter((x) => x[1] > 50).map((x) => `${x[0]}:${x[1].toFixed(0)}:${x[2]}`).join(' '));
await browser.close();

// Batch 7: frame budget while a key is held on Home (TV layout), CPU throttled to a fixed stand-in speed (6x on the reference machine; a Fire
// Stick is slower than that, this is the CI-sized stand-in; see standInRate).
// Wall-clock budgets are a loose tripwire by default (the shared CI sandbox runs at load 15+ on 2 cores: the same build measured p95 467 ms and 1033 ms
// back to back); set B7_P95=100 B7_LONG=300 on a quiet machine. The deterministic checks below (layers, blurs) do not depend on load.
// The same in-page measurement runs against any build (E2E_PORT), so before / after numbers come from one script.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

/** a fixed slice of script + layout work, timed in the page (best of three) */
const benchMs = (page: Page) =>
  page.evaluate(() => {
    const run = () => {
      const t0 = performance.now();
      let x = 0;
      for (let i = 0; i < 2e6; i++) x += Math.sqrt(i) * Math.sin(i);
      const box = document.createElement('div');
      document.body.appendChild(box);
      for (let i = 0; i < 1500; i++) {
        const d = document.createElement('div');
        d.textContent = 'tile ' + i;
        d.style.cssText = 'display:inline-block;padding:3px;width:' + (40 + (i % 50)) + 'px';
        box.appendChild(d);
      }
      void box.offsetHeight;
      box.remove();
      return performance.now() - t0 + (x > 0 ? 0 : 1e-9);
    };
    return Math.min(run(), run(), run());
  });
/** the machine the 6x budget was sized on does the bench slice in ~70 ms; a slower runner (CI ran this suite ~2x slower) gets
 * proportionally less throttling, so the page always runs at the same stand-in speed for a Fire Stick instead of at whatever the
 * runner happens to be times six. B7_RATE pins the rate. */
const BENCH_REF_MS = 70;
async function standInRate(page: Page): Promise<number> {
  if (process.env.B7_RATE) return Number(process.env.B7_RATE);
  const ms = await benchMs(page);
  const rate = Math.max(2, Math.min(6, Math.round((6 * BENCH_REF_MS) / ms * 2) / 2));
  console.log(`PERF bench ${Math.round(ms)} ms -> CPU throttle ${rate}x`);
  return rate;
}

export async function measureHold(page: Page, key: 'ArrowDown' | 'ArrowRight', ms: number, gap: number, rate?: number) {
  rate ??= await standInRate(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  await page.evaluate(() => {
    const w = window as any;
    w.__m = { d: [] as number[], lt: [] as number[], moves: 0 };
    w.__mAct = true;
    let prev = 0;
    const loop = (t: number) => {
      if (!w.__mAct) return;
      if (prev) w.__m.d.push(t - prev);
      prev = t;
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__m.lt.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch { /* */ }
    let last = '';
    const poll = () => { if (!w.__mAct) return; const k = w.__evsiuNav.getCurrentFocusKey(); if (k !== last) { last = k; w.__m.moves++; } requestAnimationFrame(poll); };
    poll();
  });
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await page.keyboard.down(key);
    await page.waitForTimeout(gap);
  }
  await page.keyboard.up(key);
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    const w = window as any;
    w.__mAct = false;
    const d: number[] = w.__m.d.slice().sort((a: number, b: number) => a - b);
    const q = (p: number) => d[Math.min(d.length - 1, Math.floor(p * d.length))] ?? 0;
    const lt: number[] = w.__m.lt;
    return { frames: d.length, p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(d[d.length - 1] ?? 0), over50: d.filter((x) => x > 50).length, longTasks: lt.length, longMax: Math.round(Math.max(0, ...lt)), longSum: Math.round(lt.reduce((a, b) => a + b, 0)), moves: w.__m.moves };
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  return r;
}

test('held Down on Home for 5 s at 6x CPU: frame times and long tasks stay inside the budget', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto('/?mockSpeed=6&layout=tv');
  await page.waitForTimeout(3000);
  await page.evaluate(() => (window as any).__evsiuNav.setFocus('HERO-play'));
  await page.waitForTimeout(800);
  const r = await measureHold(page, 'ArrowDown', 5000, 33);
  console.log('PERF held-down home 6x', JSON.stringify(r));
  expect(r.moves).toBeGreaterThan(8);
  expect(r.p95, `p95 frame ${r.p95} ms`).toBeLessThanOrEqual(Number(process.env.B7_P95 ?? 2000));
  expect(r.longMax, `worst long task ${r.longMax} ms`).toBeLessThanOrEqual(Number(process.env.B7_LONG ?? 1500));
  const app = await page.evaluate(() => (window as any).__evsiuPerf?.snapshot?.() ?? null);
  console.log('PERF app probe', JSON.stringify(app));
});

test('held Right along a Movies rail at 6x CPU', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto('/movies?mockSpeed=6&layout=tv');
  await page.waitForTimeout(3000);
  await page.evaluate(() => (window as any).__evsiuNav.setFocus('ROW-trending-0'));
  await page.waitForTimeout(800);
  const r = await measureHold(page, 'ArrowRight', 4000, 33);
  console.log('PERF held-right movies 6x', JSON.stringify(r));
  expect(r.moves).toBeGreaterThan(5);
  expect(r.p95, `p95 frame ${r.p95} ms`).toBeLessThanOrEqual(Number(process.env.B7_P95 ?? 2000));
});

test('compositing diet on the low-power path: no standing layer per card, no backdrop blur on page content', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  for (const [path, maxWillChange] of [['/', 12], ['/movies', 12], ['/live', 140]] as const) {
    await page.goto(`${path}?mockSpeed=6&layout=tv`);
    await page.waitForTimeout(3000);
    const m = await page.evaluate(() => {
      let willChange = 0;
      let blur = 0;
      let infinite = 0;
      document.querySelectorAll('#main, #main *').forEach((e) => {
        const c = getComputedStyle(e);
        if (c.willChange !== 'auto') willChange++;
        if ((c.backdropFilter && c.backdropFilter !== 'none') || ((c as any).webkitBackdropFilter && (c as any).webkitBackdropFilter !== 'none')) blur++;
        if (c.animationName !== 'none' && c.animationIterationCount.includes('infinite') && !(e.className?.toString?.() ?? '').match(/live|ping|spin|sk|pulse|progress|fx-live/)) infinite++;
      });
      return { willChange, blur, infinite };
    });
    expect(m.blur, `${path}: elements with backdrop-filter`).toBe(0);
    expect(m.willChange, `${path}: elements with will-change`).toBeLessThanOrEqual(maxWillChange);
    expect(m.infinite, `${path}: decorative infinite animations`).toBe(0);
  }
  await page.goto('/settings?mockSpeed=6&layout=tv');
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => [...document.querySelectorAll('#main *')].filter((e) => getComputedStyle(e).backdropFilter !== 'none').length), 'Settings blurs').toBe(0);
});

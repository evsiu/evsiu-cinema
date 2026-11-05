// Batch 7: frame budget while a key is held on Home (TV layout), CPU throttled 6x (a Fire Stick is slower than that, this is the CI-sized stand-in).
// The same in-page measurement runs against any build (E2E_PORT), so before / after numbers come from one script.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

export async function measureHold(page: Page, key: 'ArrowDown' | 'ArrowRight', ms: number, gap: number, rate = 6) {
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
  expect(r.p95, `p95 frame ${r.p95} ms`).toBeLessThanOrEqual(Number(process.env.B7_P95 ?? 70));
  expect(r.longMax, `worst long task ${r.longMax} ms`).toBeLessThanOrEqual(Number(process.env.B7_LONG ?? 400));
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
  expect(r.p95, `p95 frame ${r.p95} ms`).toBeLessThanOrEqual(Number(process.env.B7_P95 ?? 70));
});

// My List > Map (components/TasteMap.tsx) against the production build + BFF in MODE=mock: the switch, the bubbles, D-pad
// between bubbles, OK / click opens the title, and a TV-class frame budget (Fire TV UA, 6x CPU) for moving around.
import { expect, test, type Page } from '@playwright/test';
import { press } from './support/dpad';

async function openMap(page: Page, layout = 'web') {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/mylist');
  await page.getByTestId('mylist-view-map').click();
  // List / Map are views of one page: no address of their own
  await expect(page).toHaveURL(/\/mylist$/);
  await expect(page.getByTestId('taste-map')).toBeVisible();
}

const cardTitle = (page: Page) => page.locator('[data-testid="taste-map-card"] .tm-title').textContent();

test('My List switches to the Map: bubbles, a card for the selected title, arrows move, OK opens it', async ({ page }) => {
  await openMap(page);
  const map = page.getByTestId('taste-map');
  const canvas = map.locator('canvas').first();
  await expect(canvas).toBeVisible();
  if ((await map.getAttribute('data-engine')) === '3d') {
    // 3d-force-graph (WebGL): the scene is up when the selected title's reasons are placed on its lines
    await expect(map.locator('.tm-labels span').first()).toBeVisible();
  } else {
    // something is drawn (not a blank canvas)
    await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => {
      const x = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 3; i < x.length; i += 4 * 7) if (x[i]! > 40) lit++;
      return lit;
    })).toBeGreaterThan(200);
  }
  const first = await cardTitle(page);
  expect(first).toBeTruthy();
  await expect(page.getByTestId('taste-map-card')).toContainText(/Because you liked|You watched|A favourite|On My List|You started/);
  await page.getByTestId('taste-map-stage').focus();
  let moved = false;
  for (const k of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
    await press(page, k);
    if ((await cardTitle(page)) !== first) { moved = true; break; }
  }
  expect(moved).toBe(true);
  const now = await cardTitle(page);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await expect(page.locator('h1, .title-logo, [data-testid="title-page"]').first()).toBeVisible();
  expect(now).toBeTruthy();
  // Back returns to the Map (the view is remembered with the page, not in the address), then back to the list view
  await page.goBack();
  await expect(page).toHaveURL(/\/mylist$/);
  await expect(page.getByTestId('mylist-view-map')).toHaveAttribute('aria-pressed', 'true');
  // (PR 221 diagnostics, CI only failure: frames per second, running view transitions, held reveals, engine)
  const diag = await page.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    let n = 0;
    const snap = (extra: object) => ({ fps: n, vt: document.getAnimations().filter((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').includes('view-transition')).length, engine: document.querySelector('[data-testid="taste-map"]')?.getAttribute('data-engine'), pages: document.querySelectorAll('#main .page').length, hold: document.querySelectorAll('.rv-hold').length, ...extra });
    const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else res(snap({})); };
    requestAnimationFrame(f);
    setTimeout(() => res(snap({ timeout: true })), 4000);
  }));
  console.log('MAPDIAG', JSON.stringify(diag));
  await page.getByTestId('mylist-view-list').click();
  await expect(page.getByTestId('mylist-view-list')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.locator('body').innerText()).not.toMatch(/\bNAS\b/);
});

test('Map on a TV-class device: moving between bubbles keeps frames smooth (Fire TV UA, 6x CPU)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8101.1849N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.103 Mobile Safari/537.36' });
  const page = await ctx.newPage();
  await openMap(page, 'tv');
  await expect(page.getByTestId('taste-map')).toHaveAttribute('data-engine', '2d');
  await page.getByTestId('taste-map-stage').focus();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.evaluate(() => {
    const w = window as unknown as { __f: number[] };
    w.__f = [];
    let l = performance.now();
    const tick = (t: number) => { w.__f.push(t - l); l = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(400);
  }
  const f = await page.evaluate(() => (window as unknown as { __f: number[] }).__f.slice(3).sort((a, b) => a - b));
  const p95 = f[Math.floor(f.length * 0.95)]!;
  expect(f.length).toBeGreaterThan(60);
  expect(p95).toBeLessThan(50);
  await ctx.close();
});

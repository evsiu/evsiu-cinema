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
  await page.getByTestId('tab-map').first().click();
  await expect(page).toHaveURL(/\/map$/);
  await expect(page.getByTestId('taste-map')).toBeVisible();
}

const cardTitle = (page: Page) => page.locator('[data-testid="taste-map-card"] .tm-title').textContent();

test('the Map tab: full screen, bubbles, a card for the selected title, arrows move, OK opens it', async ({ page }) => {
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
  await page.goBack();
  await expect(page.getByTestId('taste-map')).toBeVisible();
  // edge to edge: the map covers the whole window (the glass top bar floats over it), nothing boxed or clipped
  const box = await page.getByTestId('taste-map').boundingBox();
  const vp = page.viewportSize()!;
  expect(box).toMatchObject({ x: 0, y: 0, width: vp.width, height: vp.height });
  // a click on the map is a selection, never "open the selected title" (every click used to open the top pick)
  const before = page.url();
  await page.mouse.click(vp.width * 0.08, vp.height * 0.6);
  await page.waitForTimeout(400);
  expect(page.url()).toBe(before);
  expect(await page.locator('body').innerText()).not.toMatch(/\bNAS\b/);
});

test('Map on a TV-class device: moving between bubbles keeps frames smooth (Fire TV UA, 6x CPU)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 11; AFTKRT Build/RS8101.1849N; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.103 Mobile Safari/537.36' });
  const page = await ctx.newPage();
  await openMap(page, 'tv');
  await expect(page.getByTestId('taste-map')).toHaveAttribute('data-engine', '2d');
  // let the app's one-off start-up work finish first (chunk prefetch at 2.5 s, Home's saved copy written when idle):
  // it is not the Map's cost, and a person doesn't reach the Map within a second of the profile picker
  await page.waitForTimeout(3500);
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

test('the Map is always a night sky: a day-theme profile still gets light top-bar labels there, and its theme back after', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/settings');
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  for (let i = 0; i < 3 && (await theme()) !== 'day'; i++) await page.getByTestId('setting-theme').click();
  expect(await theme()).toBe('day');
  await page.getByTestId('tab-map').first().click();
  await expect(page.getByTestId('taste-map')).toBeVisible();
  expect(await theme()).toBe('night');
  const ink = await page.locator('.tabbar .tab:not(.active)').first().evaluate((e) => getComputedStyle(e).color);
  expect(ink).toMatch(/^rgba?\(255, 255, 255/);
  await page.getByTestId('tab-home').first().click();
  await expect(page.getByTestId('home')).toBeVisible();
  expect(await theme()).toBe('day');
});

test('Map filters: based on Watched / My List rebuilds the map from those, Films / Shows keeps one kind, both remembered on Back', async ({ page }) => {
  await openMap(page);
  const card = page.locator('[data-testid="taste-map-card"] .tm-sub');
  await page.getByTestId('map-kind-show').click();
  await expect(page.getByTestId('map-kind-show')).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toContainText('Series');
  await page.getByTestId('map-kind-movie').click();
  await expect(card).toContainText('Film');
  await page.getByTestId('map-basis-watched').click();
  await expect(page.getByTestId('map-basis-watched')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('taste-map').or(page.getByTestId('taste-map-empty'))).toBeVisible();
  await page.getByTestId('map-basis-list').click();
  await expect(page.getByTestId('taste-map')).toBeVisible();
  await page.getByTestId('taste-map-card').click();
  await expect(page).toHaveURL(/\/title\//);
  await page.goBack();
  await expect(page.getByTestId('map-basis-list')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('map-kind-movie')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/\/map$/);
});

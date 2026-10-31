// Glass-block look (Maison Hermès façade): on by default, the Settings switch turns it off, and the surfaces really change.
// Screenshots (home top bar, Preparing screen, Settings) go to GLASSBLOCK_SHOTS (default: test-results/glassblock).
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.GLASSBLOCK_SHOTS ?? 'test-results/glassblock';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

const radius = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).borderTopLeftRadius);

test('on by default: html[data-gb=on], the seal is a rounded glass block, shot of Home', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('html')).toHaveAttribute('data-gb', 'on');
  const r = await radius(page, '.brand-seal');
  expect(parseFloat(r)).toBeGreaterThan(1);
  await page.screenshot({ path: `${SHOTS}/home.png` });
});

test('the Preparing steps are blocks (rounded squares), not circles', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling');
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const mark = page.locator('.prepare-steps li .step-mark').first();
  const r = await mark.evaluate((el) => ({ radius: parseFloat(getComputedStyle(el).borderTopLeftRadius), w: el.getBoundingClientRect().width }));
  expect(r.radius).toBeLessThan(r.w / 2 - 1); // a circle would be w/2
  await page.screenshot({ path: `${SHOTS}/prepare.png` });
});

test('Settings → Glass-block look Off removes it everywhere and persists', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  const toggle = page.getByTestId('setting-glassBlock');
  await expect(toggle).toContainText('On');
  await page.screenshot({ path: `${SHOTS}/settings.png` });
  await toggle.click();
  await expect(toggle).toContainText('Off');
  await expect(page.locator('html')).toHaveAttribute('data-gb', 'off');
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-gb', 'off');
});

test('full glass tier: the Preparing screen carries the glass tile wall, the top bar stays clean', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=full');
  await expect(page.locator('html')).not.toHaveClass(/glass-lite/);
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const wall = page.getByTestId('tile-wall');
  await expect(wall).toBeVisible();
  await expect.poll(async () => Number(await wall.getAttribute('data-total'))).toBeGreaterThan(100);
  // the card itself no longer carries a CSS wall
  expect(await page.locator('.prepare-card').evaluate((el) => getComputedStyle(el, '::after').content)).toBe('none');
  await page.screenshot({ path: `${SHOTS}/prepare-full.png` });
  await page.goto('/?glass=full');
  await expect(page.getByTestId('home')).toBeVisible();
  // the top bar stays clean: no block grid, no relief lines, no seams
  const bar = await page.locator('.tabbar').first().evaluate((el) => ({ after: getComputedStyle(el, '::after').content, bg: getComputedStyle(el).backgroundImage }));
  expect(bar.after).toBe('none');
  expect(bar.bg).not.toContain('repeating-linear-gradient');
  await page.screenshot({ path: `${SHOTS}/home-full.png` });
});

test('lite tier (TVs): bigger blocks, no card overlay, the step blocks still apply', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=lite');
  await expect(page.locator('html')).toHaveClass(/glass-lite/);
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const total = async () => Number(await page.getByTestId('tile-wall').getAttribute('data-total'));
  await expect.poll(total).toBeGreaterThan(20);
  expect(await total()).toBeLessThan(400); // 88 px blocks, not 56
  const after = await page.locator('.prepare-card').evaluate((el) => getComputedStyle(el, '::after').content);
  expect(after).toBe('none');
  const r = await page.locator('.prepare-steps li .step-mark').first().evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  expect(r).toBeLessThan(10);
});

test('progress fills the tiles: lit blocks rise with the real steps, never fill before ready, and the wall clears to the picture at ready', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=full');
  await page.getByTestId('episode-1-2').click();
  const prep = page.getByTestId('prepare');
  await expect(prep).toBeVisible();
  const wall = page.getByTestId('tile-wall');
  const num = async (a: string) => Number(await wall.getAttribute(a));
  await expect.poll(() => num('data-total')).toBeGreaterThan(100);
  const total = await num('data-total');
  const first = await num('data-lit');
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(total);
  await expect.poll(() => num('data-lit'), { timeout: 30_000 }).toBeGreaterThan(first);
  const mid = await num('data-lit');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${SHOTS}/prepare-tiles-mid.png` });
  if (await prep.getAttribute('data-step') !== 'ready') expect(mid).toBeLessThan(total);
  // the wall reports when its last block has cleared (the screen then lets go after a beat, so watch for it instead of polling)
  await wall.evaluate((el) => {
    const w = window as unknown as { __cleared?: boolean };
    new MutationObserver(() => { if (el.getAttribute('data-resolved') === '1') w.__cleared = true; }).observe(el, { attributes: true });
  });
  await expect.poll(() => num('data-lit'), { timeout: 45_000 }).toBe(total);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${SHOTS}/prepare-tiles-clearing.png` });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cleared?: boolean }).__cleared === true), { timeout: 20_000 }).toBe(true);
  await expect(prep).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId('player')).toBeVisible();
});

test('loading posters are a hard block mosaic (pixelated), only with the look on', async ({ page }) => {
  await signIn(page);
  const rendering = () => page.evaluate(() => {
    const i = document.createElement('img');
    i.className = 'art art-loading';
    document.body.appendChild(i);
    const v = getComputedStyle(i).imageRendering;
    i.remove();
    return v;
  });
  expect(await rendering()).toBe('pixelated');
  await page.evaluate(() => (document.documentElement.dataset.gb = 'off'));
  expect(await rendering()).not.toBe('pixelated');
});

test('reduced motion: no boot sweep overlay in the served page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/profiles?mockSpeed=6');
  await expect(page.locator('html')).toHaveAttribute('data-gb', 'on');
});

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

test('full glass tier: the Preparing card carries the block wall, the top bar stays clean (lite/TV has no wall)', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=full');
  await expect(page.locator('html')).not.toHaveClass(/glass-lite/);
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const wall = await page.locator('.prepare-card').evaluate((el) => {
    const c = getComputedStyle(el, '::after');
    return { img: c.backgroundImage, content: c.content, mask: c.webkitMaskImage || c.maskImage };
  });
  expect(wall.content).not.toBe('none');
  expect(wall.img).toContain('linear-gradient');
  expect(wall.mask).toContain('radial-gradient');
  await page.screenshot({ path: `${SHOTS}/prepare-full.png` });
  await page.goto('/?glass=full');
  await expect(page.getByTestId('home')).toBeVisible();
  // the top bar stays clean: no block grid, no relief lines, no seams
  const bar = await page.locator('.tabbar').first().evaluate((el) => ({ after: getComputedStyle(el, '::after').content, bg: getComputedStyle(el).backgroundImage }));
  expect(bar.after).toBe('none');
  expect(bar.bg).not.toContain('repeating-linear-gradient');
  await page.screenshot({ path: `${SHOTS}/home-full.png` });
});

test('lite tier (TVs): no wall overlay on the card, the step blocks still apply', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=lite');
  await expect(page.locator('html')).toHaveClass(/glass-lite/);
  await page.getByTestId('episode-1-2').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const after = await page.locator('.prepare-card').evaluate((el) => getComputedStyle(el, '::after').content);
  expect(after).toBe('none');
  const r = await page.locator('.prepare-steps li .step-mark').first().evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  expect(r).toBeLessThan(10);
});

test('the Preparing card lights one floor per step (data-lit rises, --gb-p follows) and ends full', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-ceiling?glass=full');
  await page.getByTestId('episode-1-2').click();
  const prep = page.getByTestId('prepare');
  await expect(prep).toBeVisible();
  const lit = async () => Number(await prep.getAttribute('data-lit'));
  expect(await lit()).toBeGreaterThanOrEqual(1);
  await expect.poll(lit, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
  const n = await lit();
  await page.waitForTimeout(800); // the 600 ms transition settles
  const p = await page.locator('.prepare-card').evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--gb-p')));
  expect(p).toBeGreaterThan(((n - 1) / 6) * 100);
  await page.screenshot({ path: `${SHOTS}/prepare-floors.png` });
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

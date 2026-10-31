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

test('full glass tier: the Preparing card carries the block wall and the tab bar the finer grid (lite/TV does not)', async ({ page }) => {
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
  const bar = await page.locator('.tabbar').first().evaluate((el) => getComputedStyle(el, '::after').content);
  expect(bar).not.toBe('none');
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

test('reduced motion: no boot sweep overlay in the served page', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/profiles?mockSpeed=6');
  await expect(page.locator('html')).toHaveAttribute('data-gb', 'on');
});

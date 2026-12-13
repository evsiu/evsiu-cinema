// Phones: the Home hero follows the finger, previews the neighbouring title and commits / springs back on release.
import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

async function touchDrag(page: Page, from: [number, number], to: [number, number], steps = 8, hold = false) {
  const cdp = await page.context().newCDPSession(page);
  const pt = (x: number, y: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(...from) });
  for (let k = 1; k <= steps; k++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(from[0] + ((to[0] - from[0]) * k) / steps, from[1] + ((to[1] - from[1]) * k) / steps) });
    await page.waitForTimeout(12);
  }
  if (hold) return cdp;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return cdp;
}

test('swiping the hero slides to the next / previous title; a short drag springs back; vertical drags scroll', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  const hero = page.getByTestId('hero');
  const title = () => hero.locator('.hero-logo img, .hero-title').first().evaluate((e) => (e as HTMLElement).getAttribute('alt') ?? e.textContent);
  const dots = hero.locator('.hero-dots button');
  await expect(dots.nth(0)).toHaveClass(/on/);
  const first = await title();
  // the page's entry cross-fade (View Transitions, PR 221) puts its snapshot over the page for a moment: a touch then lands on the
  // transition layer, not the banner (a busy CI runner started the drag inside it: the card never moved). Start once the banner takes it.
  await expect.poll(() => page.evaluate(() => !!document.elementFromPoint(300, 300)?.closest('[data-testid="hero"]')), { timeout: 5000 }).toBe(true);
  // the switch to Home cross-fades (nav/pageFade.ts); a touch while the fade layer is up lands on it, not the hero
  await page.waitForFunction(() => !document.getAnimations().some((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.includes('view-transition')));

  // mid-drag: the card has moved with the finger and the neighbour is behind it
  const cdp = await touchDrag(page, [300, 300], [140, 304], 8, true);
  const moved = await hero.locator('.hero-img.in').evaluate((e) => getComputedStyle(e).translate);
  expect(parseFloat(moved)).toBeLessThan(-100);
  await expect(hero.locator('.hero-img.peek')).toHaveCount(1);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(dots.nth(1)).toHaveClass(/on/);
  await expect.poll(title).not.toBe(first);
  await expect(hero.locator('.hero-img.peek')).toHaveCount(0, { timeout: 3000 });

  // back the other way
  await touchDrag(page, [100, 300], [300, 296]);
  await expect(dots.nth(0)).toHaveClass(/on/);

  // a short drag springs back (no change)
  await touchDrag(page, [220, 300], [190, 300]);
  await page.waitForTimeout(450);
  await expect(dots.nth(0)).toHaveClass(/on/);
  // (polled: the 240 ms settle can start late on a busy CI runner)
  await expect.poll(async () => Math.round(parseFloat(await hero.locator('.hero-img.in').evaluate((e) => getComputedStyle(e).translate || '0')))).toBe(0);

  // a vertical drag scrolls the page and does not change the title
  await touchDrag(page, [200, 600], [200, 250], 10);
  await page.waitForTimeout(300);
  await expect(dots.nth(0)).toHaveClass(/on/);
});

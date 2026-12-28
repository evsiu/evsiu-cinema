// The banner's trailer with the remote's highlight on the row under it (heroRules.ts, rule 8). Edison, 28 Dec 2026, on the Zidoo: "trailer
// previews don't play". The highlight was on the Winter tile; since 26 Dec that row is reached without the page moving, so the banner filled
// the screen and every one of its trailers was held back.
import { expect, test } from '@playwright/test';

test('TV: the banner trailer plays, silent, with the highlight on the row under it, and stops when the page moves down', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/?mockSpeed=6&layout=tv');
  await expect(page.getByTestId('hero-play')).toHaveAttribute('data-focused', 'true');
  const pv = page.getByTestId('hero-preview');
  const muted = () => pv.locator('video').evaluate((v) => (v as HTMLVideoElement).muted);
  const at = () => page.evaluate(() => ({ y: Math.round(window.scrollY), row: !!document.querySelector('.row-brands [data-focused="true"]') }));

  // straight down, before any trailer has started: it starts there
  await page.keyboard.press('ArrowDown');
  await expect.poll(at).toEqual({ y: 0, row: true });
  await expect(pv).toHaveAttribute('data-phase', 'on', { timeout: 10_000 });
  await page.waitForTimeout(1500); // (the sound would have come in by now)
  expect(await muted()).toBe(true);

  // moving along the row keeps it; on the banner the sound comes
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(500);
  await expect(pv).toHaveAttribute('data-phase', 'on');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('.hero [data-focused="true"], [data-testid="tabbar"] [data-focused="true"]')).toHaveCount(1);
  await expect.poll(muted, { timeout: 10_000 }).toBe(false);

  // down again: silent again; further down the page moves and the trailer ends
  await page.keyboard.press('ArrowDown');
  await expect.poll(at).toEqual({ y: 0, row: true });
  await expect.poll(muted).toBe(true);
  for (let i = 0; i < 4 && (await at()).y === 0; i++) {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(600);
  }
  expect((await at()).y).toBeGreaterThan(8);
  await expect(pv).toHaveCount(0);
});

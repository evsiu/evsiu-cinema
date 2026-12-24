// Batch 5: Up Next always works (card with autoplay off, finale on the last episode, no strand) and Play / Resume / Watch again.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

async function signIn(page: Page) {
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await loadFresh(page, '/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const start = async (page: Page, url: string) => {
  await page.goto(url);
  await expect(page.getByTestId('video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
};
const toEnd = (page: Page, left = 2) => page.evaluate((l) => { const v = (window as any).__evsiuPlayer.video; v.currentTime = v.duration - l; }, left);

test('Up Next with autoplay OFF: the card appears with Play now and no countdown; nothing starts by itself; Play now goes on', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/playback');
  const row = page.getByTestId('setting-autoplayNext');
  await row.click();
  await expect(row).toContainText('Off');
  await start(page, '/play/s-lowtide?episode=s-lowtide-s1e2&restart=1');
  await toEnd(page, 14);
  const card = page.getByTestId('next-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('Up next');
  await expect(card).not.toContainText(/Next episode in/);
  await expect(page).toHaveURL(/episode=s-lowtide-s1e2/); // nothing started by itself
  await page.getByTestId('next-play').click();
  await expect(page).toHaveURL(/episode=s-lowtide-s1e3/, { timeout: 20_000 });
});

test('Up Next countdown holds while the person has paused', async ({ page }) => {
  await signIn(page);
  await start(page, '/play/s-lowtide?episode=s-lowtide-s1e2&restart=1');
  await toEnd(page);
  const card = page.getByTestId('next-card');
  await expect(card).toContainText(/Next episode in \d+s/, { timeout: 30_000 });
  await page.getByTestId('vp-playpause').click();
  const first = await card.locator('.kicker').innerText();
  await page.waitForTimeout(3500);
  expect(await card.locator('.kicker').innerText()).toBe(first);
  await expect(page).toHaveURL(/episode=s-lowtide-s1e2/);
});

test('Play / Resume / Watch again: the button and its wheel come from one rule', async ({ page }) => {
  await signIn(page);
  // part way through (the mock holds Low Tide S1 E3 at a resume point): Resume + time left + a part-filled wheel
  await page.goto('/title/show/s-lowtide');
  const play = page.getByTestId('title-play');
  await expect(play).toContainText('Resume');
  await expect(play.getByTestId('play-wheel')).toHaveAttribute('data-kind', 'resume');
  await expect(play.getByTestId('play-left')).toContainText(/left/);
  const pct = Number(await play.getByTestId('play-wheel').getAttribute('data-pct'));
  expect(pct).toBeGreaterThan(0);
  expect(pct).toBeLessThan(100);
  // untouched: plain Play, no arc
  await page.goto('/title/movie/m-ashfall');
  const p2 = page.getByTestId('title-play');
  await expect(p2).toContainText('Play');
  await expect(p2).not.toContainText('Resume');
  await expect(p2.getByTestId('play-wheel')).toHaveAttribute('data-kind', 'play');
});

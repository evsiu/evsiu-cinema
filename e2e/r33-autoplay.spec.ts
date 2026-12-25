// Round 33: one play/pause rule — it plays by itself, and stays paused only after a person pauses it.
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/play/m-glasshouse?restart=1');
  await expect(page.getByTestId('video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
}
const paused = (page: Page) => page.evaluate(() => (window as any).__evsiuPlayer.video.paused as boolean);
const time = (page: Page) => page.evaluate(() => (window as any).__evsiuPlayer.video.currentTime as number);

test('a pause nobody asked for (the OS, another app) is put right by itself', async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).__evsiuPlayer.video.pause());
  await expect.poll(() => paused(page), { timeout: 8000 }).toBe(false);
});

test('a person pauses: it stays paused, even through a seek-free wait; Play resumes', async ({ page }) => {
  await open(page);
  await page.getByTestId('vp-playpause').click();
  await expect.poll(() => paused(page)).toBe(true);
  await page.waitForTimeout(3500);
  expect(await paused(page)).toBe(true);
  await page.getByTestId('vp-playpause').click();
  await expect.poll(() => paused(page)).toBe(false);
});

test('a seek anywhere on the bar plays, even from a manual pause', async ({ page }) => {
  await open(page);
  await page.getByTestId('vp-playpause').click();
  await expect.poll(() => paused(page)).toBe(true);
  const bar = page.locator('.vp-track');
  const box = (await bar.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height / 2);
  await expect.poll(() => paused(page), { timeout: 8000 }).toBe(false);
  const t0 = await time(page);
  await page.waitForTimeout(1500);
  expect(await time(page)).toBeGreaterThan(t0);
});

test('Preparing screen: no invented percentage before a source loads, real bytes while it loads', async ({ page }) => {
  // (real speed: the loading lasts 12 s then. At 3 it was 4 s, too short for a slow machine to open Details and read them)
  await page.goto('/profiles?mockSpeed=1');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=1');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/title/movie/m-ashfall');
  await page.getByTestId('title-play').click();
  const prep = page.getByTestId('prepare');
  await expect(prep).toBeVisible();
  await expect(prep).toHaveAttribute('data-measured', '0');
  await expect(page.getByTestId('prepare-pct')).toHaveCount(0);
  await expect(page.getByTestId('prepare-stage')).toHaveText(/Asking your server|Finding a copy/); // plain words, no time estimates in the app
  await expect(prep).toHaveAttribute('data-measured', '1', { timeout: 30_000 });
  await expect(page.getByTestId('prepare-pct')).toContainText('%');
  await expect(prep).not.toContainText(/GB/); // sizes are the admin's, behind Details
  await page.getByTestId('prepare-details').click();
  await expect(prep).toContainText(/GB/);
  await expect(page.getByTestId('prepare-elapsed')).toContainText(/\d:\d\d elapsed/);
});

test('autoplay next episode starts by itself (no loader left, no press needed); Previous goes back', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/play/s-lowtide?episode=s-lowtide-s1e2&restart=1');
  await expect(page.getByTestId('video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
  await expect(page.getByTestId('vp-prev')).toHaveCount(1);
  // the icon matches reality
  await expect(page.getByTestId('vp-playpause')).toHaveAttribute('aria-label', 'Pause');
  // run to the end: the countdown hands over to the next episode
  await page.evaluate(() => { const v = (window as any).__evsiuPlayer.video; v.currentTime = v.duration - 2; });
  await expect(page).toHaveURL(/episode=s-lowtide-s1e3/, { timeout: 40_000 });
  await expect.poll(() => page.evaluate(() => { const v = (window as any).__evsiuPlayer?.video; return v ? !v.paused && v.currentTime > 0.5 : false; }), { timeout: 30_000 }).toBe(true);
  await expect(page.locator('.vp-loading, .player-center .meta-loader')).toHaveCount(0);
  await expect(page.getByTestId('vp-playpause')).toHaveAttribute('aria-label', 'Pause');
  // Previous episode
  await page.mouse.move(500, 500);
  await page.getByTestId('vp-prev').click();
  await expect(page).toHaveURL(/episode=s-lowtide-s1e2/);
});

test('the next-episode countdown really counts down and hands over; panels sit above the play bar', async ({ page }) => {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/play/s-lowtide?episode=s-lowtide-s1e4&restart=1');
  await expect(page.getByTestId('video')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
  // the language panel never overlaps the control bar
  await page.mouse.move(500, 500);
  await page.getByText('Language').first().click();
  const panel = page.locator('.vp-panel').first();
  await expect(panel).toBeVisible();
  const [pb, bt] = await Promise.all([panel.boundingBox(), page.locator('.vp-bottom').boundingBox()]);
  expect(pb!.y + pb!.height).toBeLessThanOrEqual(bt!.y + 1);
  // …and shares the bar's right edge
  expect(Math.abs(pb!.x + pb!.width - (bt!.x + bt!.width))).toBeLessThanOrEqual(2);
  await page.keyboard.press('Escape');
  await page.evaluate(() => { (window as any).__evsiuPlayer.video.currentTime = 52.5; });
  const card = page.getByTestId('next-card');
  await expect(card).toContainText('Next episode in');
  const [cb, bt2] = await Promise.all([card.boundingBox(), page.locator('.vp-bottom').boundingBox()]);
  expect(Math.abs(cb!.x + cb!.width - (bt2!.x + bt2!.width))).toBeLessThanOrEqual(2);
  const first = Number(/in (\d+)s/.exec((await card.textContent()) ?? '')?.[1]);
  await expect.poll(async () => Number(/in (\d+)s/.exec((await card.textContent().catch(() => '')) ?? '')?.[1] ?? 99), { timeout: 8000 }).toBeLessThan(first - 1);
  await expect(page).toHaveURL(/episode=s-lowtide-s1e5/, { timeout: 25_000 });
});

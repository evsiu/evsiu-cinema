// Round 15: the next episode is pre-warmed shortly after an episode starts (not at 50 %), so a torrent has the whole
// current episode to arrive; the mock reel is 60 s long, so "settled in" is min(90 s, half) = 30 s here.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __evsiuPrewarm: unknown[] }).__evsiuPrewarm = [];
  });
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const seek = (page: Page, sec: number) =>
  page.evaluate((s) => { (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.currentTime = s; }, sec);
const sent = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __evsiuPrewarm: { reason: string; result: string }[] }).__evsiuPrewarm).filter((x) => x.reason === 'next-episode' && x.result === 'sent').length);

test('next episode (not on the NAS) is requested once playback has settled in, and only once', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/s-orbit?episode=s-orbit-s2e6&restart=1'); // the last ready episode: S3 is still On demand
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 20_000 }).toBeGreaterThan(0.2);
  await seek(page, 8);
  await page.waitForTimeout(1200);
  expect(await sent(page)).toBe(0); // 8 s in: nothing yet
  await seek(page, 35);
  await expect.poll(() => sent(page), { timeout: 10_000 }).toBe(1);
  await seek(page, 10);
  await seek(page, 40);
  await page.waitForTimeout(1200);
  expect(await sent(page)).toBe(1); // once per play
});

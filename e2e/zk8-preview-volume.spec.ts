// Preview volume defaults to the volume the player is set to: ONE persisted value (localStorage `evsiu.cinema.player.volume` = { v, muted }, the same one the
// player writes, e2e/r10-volume.spec.ts), read by the hero / title / tile previews through shared/previewVolume.ts. Muted playback silences previews; the
// Settings "Preview volume: Custom" level is never above the player's.
import { expect, test, type Page } from '@playwright/test';

const KEY = 'evsiu.cinema.player.volume';
const gain = (v: number) => Math.pow(v / 100, 1.5); // previewGain / playerGain (web/src/components/previewGain.ts)

async function openHome(page: Page, vol: { v: number; muted: boolean } | null, extra: Record<string, unknown> = {}, layout: 'web' | 'tv' = 'web') {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  if (vol || Object.keys(extra).length)
    await page.addInitScript(([k, v, e]) => { if (v) localStorage.setItem(k as string, JSON.stringify(v)); for (const [kk, vv] of Object.entries(e as Record<string, string>)) localStorage.setItem(kk, vv); }, [KEY, vol, extra] as const);
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
}
const heroVolume = (page: Page) => page.evaluate(() => { const v = document.querySelector<HTMLVideoElement>('[data-testid="hero-preview"] video'); return v ? { vol: v.volume, muted: v.muted, playing: !v.paused } : null; });

test('the hero preview plays at the volume the player is set to (same persisted value)', async ({ page }) => {
  test.setTimeout(150_000);
  await openHome(page, { v: 35, muted: false });
  await expect.poll(async () => (await heroVolume(page))?.vol ?? -1, { timeout: 60_000, message: 'the preview ramps to the playback level' }).toBeCloseTo(gain(35), 2);
  const h = (await heroVolume(page))!;
  expect(h.muted).toBe(false);
  expect(h.vol).toBeLessThanOrEqual(gain(35) + 0.005); // never above the playback level
});

test('a TV has no in-app level: previews play at full whatever level was saved (the remote is the volume)', async ({ page }) => {
  test.setTimeout(150_000);
  await openHome(page, { v: 35, muted: true }, {}, 'tv');
  await expect.poll(async () => (await heroVolume(page))?.vol ?? -1, { timeout: 60_000 }).toBeCloseTo(1, 2);
  expect((await heroVolume(page))!.muted).toBe(false);
});

test('a muted player keeps previews silent', async ({ page }) => {
  test.setTimeout(150_000);
  await openHome(page, { v: 80, muted: true });
  await expect.poll(async () => (await heroVolume(page)) !== null, { timeout: 60_000 }).toBe(true);
  await page.waitForTimeout(2500);
  const h = (await heroVolume(page))!;
  expect(h.muted || h.vol === 0).toBe(true);
});

test('the player writes the value the previews read: change it in the player, the next preview follows', async ({ page }) => {
  test.setTimeout(180_000);
  // desktop layout: the player has the volume slider (a TV keeps the remote's volume)
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
  await page.goto('/play/m-meridian?restart=1');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(0.3);
  await page.mouse.move(500, 500);
  await page.getByTestId('vp-volume').hover();
  const track = page.getByTestId('vp-volume-slider').locator('.vol-track');
  await page.waitForTimeout(400);
  const box = (await track.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  await expect(page.getByTestId('vp-volume-slider')).toHaveAttribute('aria-valuenow', '30');
  const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), KEY);
  expect(saved).toEqual({ v: 30, muted: false });
  await page.goto('/?mockSpeed=6&layout=web');
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 60_000 });
  await page.mouse.click(5, 5); // a user activation, as a person at a desktop has
  await expect.poll(async () => (await heroVolume(page))?.vol ?? -1, { timeout: 60_000 }).toBeCloseTo(gain(30), 2);
});

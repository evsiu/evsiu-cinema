// Spacing seen on the live server (23 Dec 2026) that the demo has no data for: two groups on Settings > Server touched, and six-digit
// estimates on Settings > Stats sat against each other.
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

const SIZES = [
  { name: 'TV', width: 1920, height: 1080, q: '?layout=tv&fx=off' },
  { name: 'narrow window', width: 1000, height: 800, q: '?layout=web&fx=off' },
  { name: 'phone', width: 390, height: 844, q: '?layout=web&fx=off' },
];

test('groups on Server keep a gap; large estimates on Stats keep clear of each other', async ({ page }) => {
  const range = (estimate: number, low: number, high: number) => ({ estimate, low, high, checked: 400, ready: true });
  await page.route('**/api/stats', async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), reach: { movie: range(131_000, 84_000, 180_000), show: range(152_000, 131_000, 174_000) } } });
  });
  await signIn(page);
  for (const s of SIZES) {
    await page.setViewportSize({ width: s.width, height: s.height });
    await page.goto(`/settings/server${s.q}`);
    await expect(page.getByTestId('settings-server-tools')).toBeVisible();
    const gap = async () => {
      const a = (await page.getByTestId('settings-tile-changes').boundingBox())!;
      const b = (await page.getByTestId('settings-server-tools').boundingBox())!;
      return b.y - (a.y + a.height);
    };
    await expect.poll(gap, { message: s.name }).toBeGreaterThan(10);
    await page.goto(`/settings/stats${s.q}`);
    await expect(page.getByTestId('stat-get-movies')).toContainText('131,000');
    await page.evaluate(() => document.fonts.ready);
    // the words themselves, not their boxes: a figure never wraps, so a long one would run into the next column
    const clear = await page.evaluate(() => {
      const box = (id: string) => {
        const g = document.createRange();
        g.selectNodeContents(document.querySelector(`[data-testid="${id}"] .stat-big`)!);
        return g.getBoundingClientRect();
      };
      return box('stat-get-shows').left - box('stat-get-movies').right;
    });
    expect(clear, s.name).toBeGreaterThan(14);
  }
});

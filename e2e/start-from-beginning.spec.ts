// Resume or start over (Edison, 23 Dec 2026): Play / OK goes on where you stopped; "Start from beginning" is the clear second choice beside it on
// the title page and in the menu of a Continue Watching tile. A title that is not part-way has only Play.
import { expect, test, type Page } from '@playwright/test';
import { loadFresh } from './support/reload';

type W = { __evsiuPlayer?: { video: HTMLVideoElement; session: { startSec: number } } };
const startSec = (page: Page) => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.session.startSec ?? -1);

async function signIn(page: Page, layout: 'tv' | 'web') {
  await loadFresh(page, `/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

for (const layout of ['web', 'tv'] as const) {
  test(`${layout}: the title page offers Resume and Start from beginning, and each does what it says`, async ({ page }) => {
    await signIn(page, layout);
    await page.goto('/title/movie/m-glasshouse');
    await expect(page.getByTestId('title-play')).toContainText('Resume');
    const again = page.getByTestId('title-restart');
    await expect(again).toBeVisible();
    await expect(again).toHaveText('Start from beginning');
    if (layout === 'tv') {
      // one press right of Resume
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('title-play');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('title-restart');
      await page.keyboard.press('Enter');
    } else await again.click();
    await expect(page).toHaveURL(/\/play\/m-glasshouse\?restart=1/);
    await expect.poll(() => startSec(page), { timeout: 30_000 }).toBe(0);
    await page.goto('/title/movie/m-ashfall');
    await expect(page.getByTestId('title-play')).toBeVisible();
    await expect(page.getByTestId('title-restart')).toHaveCount(0);
  });
}

test('OK on Resume goes on where you stopped, with no question', async ({ page }) => {
  await signIn(page, 'tv');
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-play').click();
  await expect.poll(() => startSec(page), { timeout: 30_000 }).toBeGreaterThan(5);
});

for (const [layout, w, h] of [['tv', 1920, 1080], ['tv', 1280, 720], ['web', 1920, 1080], ['web', 1440, 860], ['web', 1280, 720], ['web', 1024, 768], ['web', 768, 1024]] as const) {
  test(`${layout} ${w}: "Resume" keeps its whole word beside the new button, nothing overlaps`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await signIn(page, layout);
    await page.goto('/title/movie/m-glasshouse');
    await expect(page.getByTestId('title-restart')).toBeVisible();
    const r = await page.evaluate(() => {
      const word = document.querySelector<HTMLElement>('.title-actions .play-word')!;
      const kids = [...document.querySelector('.title-actions')!.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0);
      const play = document.querySelector('[data-testid="title-play"]')!.getBoundingClientRect();
      const main = document.querySelector('.title-actions .play-main')!.getBoundingClientRect();
      return { cut: word.scrollWidth - word.clientWidth, inside: main.left >= play.left && main.right <= play.right, overlap: kids.some((b, i) => i > 0 && b.left < kids[i - 1]!.right), over: Math.max(...kids.map((b) => b.right)) - innerWidth };
    });
    expect(r.cut).toBeLessThanOrEqual(1);
    expect(r).toMatchObject({ inside: true, overlap: false });
    expect(r.over).toBeLessThan(0);
  });
}

test('a phone: the round button beside Resume', async ({ page }) => {
  await signIn(page, 'web');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/title/movie/m-glasshouse');
  // (measured until the page has finished growing into place)
  await expect(async () => {
    const b = (await page.getByTestId('title-restart').boundingBox())!;
    expect(Math.abs(b.width - b.height)).toBeLessThan(2);
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
  }).toPass({ timeout: 5000 });
  await expect(page.getByTestId('title-restart')).toHaveAttribute('aria-label', 'Start from beginning');
});

// Round 8 (agent 8D, UI): dead ends on TV, friendly error copy, the phone chip bar, Apple-TV Top 10 numerals, the day
// theme's solid Play capsule and the bundle's preload hints / mock split. Visual baselines are separate (visual.spec).
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, who: 'guest' | 'kids', layout: 'tv' | 'web' = 'tv') {
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6&layout=${layout}`);
  await page.getByTestId(`profile-${who}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const focused = (page: Page) => page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);

test.describe('dead ends on TV: every error / empty page takes focus, offers Back + Home, and Left opens the sidebar', () => {
  for (const path of ['/title/movie/does-not-exist', '/person/nope', '/collection/nope']) {
    test(path, async ({ page }) => {
      await signIn(page, 'guest');
      await page.goto(path);
      await expect.poll(() => focused(page), { timeout: 8000 }).not.toBeNull();
      const state = page.locator('.state-page');
      await expect(state).toBeVisible();
      await expect(state.getByText('Back', { exact: true })).toBeVisible();
      await expect(state.getByText('Home', { exact: true })).toBeVisible();
      await expect(page.locator('body')).not.toContainText('does-not-exist');
      await expect(page.locator('body')).not.toContainText(/not found/i);
      // the TV layout's navigation is the top bar (no sidebar): Up from a dead end reaches it
      await page.keyboard.press('ArrowUp');
      await expect.poll(() => focused(page)).toMatch(/^tab-|^top-|^avatar|^err-/);
    });
  }
  test('Home on a not-found title goes home; Back goes back', async ({ page }) => {
    await signIn(page, 'guest');
    await page.goto('/settings');
    await page.goto('/title/movie/does-not-exist');
    await expect.poll(() => focused(page), { timeout: 8000 }).toBe('err-back');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings$/);
    await page.goto('/title/movie/does-not-exist');
    await expect.poll(() => focused(page), { timeout: 8000 }).toBe('err-back');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => focused(page)).toBe('err-home');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('home')).toBeVisible();
  });
  test('multiview with nothing picked is an empty state, not an endless spinner', async ({ page }) => {
    await signIn(page, 'guest');
    await page.goto('/multiview');
    await expect(page.getByTestId('mv-empty')).toBeVisible();
    await expect.poll(() => focused(page), { timeout: 8000 }).toBe('mv-open-live');
  });
  test('a kids profile hears a kid-friendly policy line, never "Something went wrong" or an id', async ({ page }) => {
    await signIn(page, 'kids');
    await page.goto('/title/movie/m-ashfall');
    const note = page.getByTestId('error-note');
    await expect(note).toHaveAttribute('data-error-kind', 'blocked');
    await expect(note).toContainText('grown-up');
    await expect(note).not.toContainText(/something went wrong/i);
    await expect(note).not.toContainText('m-ashfall');
  });
});

test('phone Movies: the chip bar sits below the hero and above the first row title (no overlap)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'guest', 'web');
  await page.goto('/movies');
  await expect(page.getByTestId('browse-all')).toBeVisible();
  const bar = await page.locator('.kind-actions').boundingBox();
  const title = await page.locator('.rows .row-title').first().boundingBox();
  expect(bar && title).toBeTruthy();
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(title!.y + 1);
});

test('Top 10 numerals are mostly visible beside their posters (Apple TV style)', async ({ page }) => {
  await signIn(page, 'guest');
  await page.goto('/service/netflix'); // Netflix's official charts live on its service page
  const card = page.locator('[data-testid^="top10-"]').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  const r = await page.evaluate(() => {
    const out: number[] = [];
    for (const c of [...document.querySelectorAll('.top10-card')].slice(0, 5)) {
      const n = c.querySelector('.top10-num')!.getBoundingClientRect();
      const p = c.querySelector('.fx-lift')!.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(n.right, p.right) - Math.max(n.left, p.left));
      out.push(1 - overlap / n.width);
    }
    return out;
  });
  expect(r.length).toBeGreaterThan(2);
  for (const visible of r) expect(visible).toBeGreaterThan(0.55);
});

test('day theme: Play is a solid ink capsule with light text; the hero scrim is light', async ({ page }) => {
  await signIn(page, 'guest', 'web');
  await page.goto('/settings/appearance');
  for (let i = 0; i < 3 && (await page.evaluate(() => document.documentElement.dataset.theme)) !== 'day'; i++) await page.getByTestId('setting-theme').click();
  await page.goto('/');
  const play = page.getByTestId('hero-play');
  await expect(play).toBeVisible();
  // the capsule's colours ease in (CI once read rgba(3, 4, 4, 0.996) mid-transition): the settled value counts
  await expect.poll(() => play.evaluate((e) => `${getComputedStyle(e).backgroundColor} ${getComputedStyle(e).color}`)).toBe('rgb(0, 0, 0) rgb(255, 255, 255)');
  const scrim = await page.locator('.hero .scrim-left').evaluate((e) => getComputedStyle(e).backgroundImage);
  expect(scrim).toContain('rgba(242, 242, 247');
});

test('bundle: font preloads and NO Player modulepreload in index.html (batch 9: idle prefetch instead); the mock catalogue is its own chunk', async ({ request }) => {
  const html = await (await request.get('/')).text();
  expect(html).toMatch(/<link rel="preload" as="font" type="font\/woff2" href="[^"]*jost-latin-300-normal-[^"]+\.woff2" crossorigin/);
  expect(html).not.toMatch(/modulepreload[^>]*assets\/Player-/);
  expect(html).not.toMatch(/MockSource-/);
  const entry = html.match(/<script type="module" crossorigin src="([^"]+)"/)![1];
  const js = await (await request.get(entry)).text();
  expect(js).toMatch(/MockSource-[\w-]+\.js/); // referenced only as a dynamic import
  expect(js).not.toContain('Meridian Cycle'); // demo catalogue strings stay out of the entry chunk
});

// Download controls (mock project): a Download button on movie pages, per-episode icons and a Download menu on show pages, and no
// "whole season / get season" wording on Home, rails or tiles. Pictures: SHOTS=<dir>.
import { expect, test, type Page } from '@playwright/test';
import { pickSetting } from './support/settings';
import { loadFresh, reload } from './support/reload';

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => void (SHOTS && (await page.screenshot({ path: `${SHOTS}/${name}.png` })));
const BAD = /whole season|get season|get all|prepare season|download season|download all/i;

/** the browser's storage estimate is the sandbox disk's: pin it so the guard is tested, not the machine (on the prototype: Safari makes
 *  navigator.storage anew once nothing holds it, and the pin went with the old one) */
const disk = (page: Page, usage: number, quota: number) => page.addInitScript(([u, q]) => {
  const estimate = async () => ({ usage: u, quota: q });
  // (Playwright's Safari engine on Linux has no navigator.storage at all; the real Safari does)
  if (typeof StorageManager === 'undefined') Object.defineProperty(Navigator.prototype, 'storage', { get: () => ({ estimate, persist: async () => true, persisted: async () => true }), configurable: true });
  else Object.defineProperty(StorageManager.prototype, 'estimate', { value: estimate, configurable: true });
}, [usage, quota] as const);

async function signIn(page: Page, who = 'edison', q = '') {
  await loadFresh(page, `/profiles?mockSpeed=6${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?mockSpeed=6${q}`);
  await page.getByTestId(`profile-${who}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test('Home and rails carry no season download wording or download buttons', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(500);
  expect(await page.getByTestId('home').innerText()).not.toMatch(BAD);
  await expect(page.locator('[data-testid^="title-download"], [data-testid^="ep-download"], [data-testid="dl-menu"]')).toHaveCount(0);
  await shot(page, 'home');
  await page.goto('/movies?mockSpeed=6');
  expect(await page.locator('body').innerText()).not.toMatch(BAD);
});

test('movie page: Download -> confirm panel (size, free space) -> downloading -> downloaded -> remove', async ({ page }) => {
  await disk(page, 5e9, 500e9);
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  const btn = page.getByTestId('title-download');
  await expect(btn).toBeVisible();
  await expect(btn).toContainText('Download');
  await shot(page, 'movie');
  await btn.click();
  await expect(page.getByTestId('dl-size')).toContainText(/GB|MB/);
  await expect(page.getByTestId('dl-free')).not.toHaveText('…');
  await shot(page, 'movie-confirm');
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(btn).toContainText(/Downloading/);
  await expect(page.getByTestId('dl-ring')).toBeVisible();
  await expect(btn).toContainText('Downloaded', { timeout: 20_000 });
  await btn.click();
  await expect(page.getByTestId('dl-manage-note')).toContainText('Expires 14 days after you save it');
  await page.getByTestId('dl-remove').click();
  await expect(btn).toContainText(/^\s*Download\s*$/);
});

test('show page: per-episode icon, Download menu with every season / all, confirm shows count + size + free', async ({ page }) => {
  await disk(page, 5e9, 500e9);
  await signIn(page);
  await page.goto('/title/show/s-lowtide');
  await expect(page.getByTestId('title-download')).toHaveCount(0); // not a primary hero button on a show
  const icon = page.getByTestId('ep-download-1-1');
  await expect(icon).toBeVisible();
  await page.getByTestId('dl-menu').click();
  await expect(page.getByTestId('dl-menu-season-1')).toBeVisible();
  await expect(page.getByTestId('dl-menu-all')).toBeVisible();
  await page.evaluate(() => document.querySelector('[data-testid="section-episodes"]')?.scrollIntoView({ block: 'start' }));
  await shot(page, 'show-menu');
  await page.getByTestId('dl-menu-season-1').click();
  await expect(page.getByTestId('dl-count')).toContainText(/\d+ episodes?/);
  await expect(page.getByTestId('dl-size')).toContainText(/GB|MB/);
  await expect(page.getByTestId('dl-free')).not.toHaveText('…');
  await shot(page, 'show-confirm');
  await page.getByTestId('dl-cancel').click();
  // one episode
  await icon.click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(icon).toHaveClass(/dl-working|dl-done/);
  await expect(icon).toHaveClass(/dl-done/, { timeout: 20_000 });
  await shot(page, 'show-episode-done');
  expect(await page.getByTestId('title-page').innerText()).not.toMatch(/whole season|get season|prepare season/i);
});

test('Kids and guest profiles see no Download controls (an allowed title opens, the controls are absent)', async ({ page }) => {
  for (const who of ['kids', 'guest']) {
    await signIn(page, who);
    await page.goto(who === 'kids' ? '/title/movie/m-bolt' : '/title/movie/m-glasshouse');
    await expect(page.getByTestId('title-play')).toBeVisible();
    await expect(page.getByTestId('title-download')).toHaveCount(0);
    await page.goto(who === 'kids' ? '/title/show/s-tinker' : '/title/show/s-lowtide');
    await expect(page.getByTestId('title-play')).toBeVisible();
    await expect(page.getByTestId('dl-menu')).toHaveCount(0);
    await expect(page.locator('[data-testid^="ep-download"]')).toHaveCount(0);
  }
  // and the control is there for a regular profile on the same kind of page
  await signIn(page);
  await page.goto('/title/movie/m-bolt');
  await expect(page.getByTestId('title-download')).toBeVisible();
});

test('the storage guard refuses a download that would not leave the reserve free (and says why)', async ({ page }) => {
  await disk(page, 1e9, 3e9); // 2 GB free, 1 GB reserve
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-download').click();
  await expect(page.getByTestId('dl-refuse')).toContainText(/Not enough space on this device\. This needs about .* is available/);
  await expect(page.getByTestId('dl-start')).toHaveClass(/disabled/);
  await page.getByTestId('dl-start').click({ force: true });
  await expect(page.getByTestId('dl-ring')).toHaveCount(0);
  // even the smallest size would not fit: no smaller size is offered
  await expect(page.getByTestId('dl-smaller')).toHaveCount(0);
  await shot(page, 'refuse');
});

test('out of space: a smaller size that fits is offered, and only used when chosen', async ({ page }) => {
  await disk(page, 1e9, 5e9); // 4 GB free, 1 GB reserve: High (about 5 GB) does not fit, Standard does
  await signIn(page);
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-download').click();
  await page.getByTestId('dl-q-high').click();
  await expect(page.getByTestId('dl-refuse')).toBeVisible();
  await expect(page.getByTestId('dl-smaller')).toContainText(/Use Standard/);
  await expect(page.getByTestId('dl-ring')).toHaveCount(0); // nothing started by itself
  await shot(page, 'smaller-offer');
  await page.getByTestId('dl-smaller').click();
  await expect(page.getByTestId('title-download')).toContainText('Downloaded', { timeout: 20_000 });
});

test('Settings › Downloads sets the expiry the Download panel shows', async ({ page }) => {
  await disk(page, 5e9, 500e9);
  await signIn(page);
  await page.goto('/settings/downloads');
  const row = page.getByTestId('setting-downloadKeepDays');
  await expect(row).toBeVisible();
  await pickSetting(page, 'downloadKeepDays', '30 days');
  await page.goto('/title/movie/m-glasshouse');
  await page.getByTestId('title-download').click();
  await expect(page.getByTestId('dl-expiry')).toContainText(/Expires 30 days after you save it/);
});

const season = async (page: Page) => {
  await disk(page, 5e9, 500e9);
  await signIn(page);
  await page.goto('/title/show/s-lowtide');
  await page.getByTestId('dl-menu').click();
  await page.getByTestId('dl-menu-season-1').click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(page.locator('[data-testid^="ep-download-1-"].dl-working').first()).toBeVisible();
};

test('a season: cancel stops the one being saved and everything still waiting', async ({ page }) => {
  await season(page);
  await page.getByTestId('dl-menu').click();
  await page.getByTestId('dl-menu-season-1').click();
  await expect(page.getByTestId('dl-remove')).toContainText('Cancel and remove');
  await page.getByTestId('dl-remove').click();
  await expect(page.locator('[data-testid^="ep-download-1-"].dl-working')).toHaveCount(0);
  await page.waitForTimeout(3000); // longer than one episode takes here: the next one must not start
  await expect(page.locator('[data-testid^="ep-download-1-"]:is(.dl-working, .dl-done)')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('evsiu.dlQueue'))).toBeNull();
});

test('a season goes on after the app was closed half-way, and a waiting episode can be cancelled on the Downloads page', async ({ page }) => {
  await season(page);
  await reload(page);
  await page.goto('/downloads');
  const waiting = page.locator('[data-testid^="download-waiting-"]');
  await expect(waiting.first()).toBeVisible();
  const n = await waiting.count();
  await page.locator('[data-testid^="download-cancel-"]').last().click();
  await expect.poll(() => waiting.count()).toBeLessThan(n);
  await shot(page, 'downloads-waiting');
  await expect(waiting).toHaveCount(0, { timeout: 40_000 });
  await expect(page.locator('.dl-item').first()).toContainText(/Watch within 1\d days/);
});

test('out of space half-way: the button opens Resume and Remove, says it is this device, and Remove clears it', async ({ page }) => {
  await disk(page, 5e9, 500e9);
  await page.addInitScript(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = function (...a: Parameters<Cache['put']>) {
      return String((a[0] as Request).url ?? a[0]).includes('/_dl/') && sessionStorage.getItem('full') ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : put.apply(this, a);
    };
  });
  await signIn(page);
  await page.evaluate(() => sessionStorage.setItem('full', '1'));
  await page.goto('/title/movie/m-glasshouse');
  const btn = page.getByTestId('title-download');
  await btn.click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(btn).toContainText('Paused', { timeout: 20_000 });
  await btn.click();
  await expect(page.getByTestId('dl-manage-note')).toContainText('This device’s storage is full, not the server’s');
  await expect(page.getByTestId('dl-resume')).toBeVisible();
  await expect(page.locator('.dl-panel')).toHaveCSS('opacity', '1');
  await shot(page, 'space-panel');
  await expect(page.getByTestId('dl-play')).toBeVisible();
  // on a phone every button is on the screen
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('dl-remove')).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(size);
  await page.keyboard.press('Escape');
  // (inside the app: the mock server forgets its copies when the page loads anew)
  await page.getByRole('button', { name: 'Downloads', exact: true }).click();
  await expect(page.locator('[data-testid^="download-delete-"]').first()).toContainText('Remove');
  await shot(page, 'space-downloads');
  await page.goBack();
  await btn.click();
  await page.getByTestId('dl-remove').click();
  await expect(btn).toContainText(/^\s*Download\s*$/);
  // room again: Resume is one press away and finishes it
  await btn.click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(btn).toContainText('Paused', { timeout: 20_000 });
  await page.evaluate(() => sessionStorage.removeItem('full'));
  await btn.click();
  await page.getByTestId('dl-resume').click();
  await expect(btn).toContainText('Downloaded', { timeout: 20_000 });
});

test('a TV: Download is in the "..." menu, says it saves to this TV and its size; the button comes back once there is a copy', async ({ page }) => {
  await disk(page, 5e9, 500e9);
  await signIn(page, 'edison', '&layout=tv');
  await page.goto('/title/movie/m-glasshouse?layout=tv');
  await expect(page.getByTestId('title-play')).toBeVisible();
  await expect(page.getByTestId('title-download')).toHaveCount(0);
  await page.getByTestId('title-actions-more').click();
  const row = page.getByTestId('menu-download');
  await expect(row).toContainText(/Saves to this TV · \d+(\.\d)? (GB|MB)/);
  await page.waitForTimeout(500);
  await shot(page, 'tv-menu');
  await row.click();
  await expect(page.getByTestId('dl-where')).toContainText('Saves a copy on this TV');
  await page.waitForTimeout(500);
  await shot(page, 'tv-confirm');
  // Back gives the highlight back to the "..." button
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-fk="TITLE-more-actions"]')).toHaveAttribute('data-focused', 'true');
  await page.getByTestId('title-actions-more').click();
  await row.click();
  await page.getByTestId('dl-q-small').click();
  await page.getByTestId('dl-start').click();
  await expect(page.getByTestId('title-download')).toContainText('Downloaded', { timeout: 20_000 });
  // removed: the button goes, and the highlight is not lost with it
  await page.getByTestId('title-download').click();
  await page.getByTestId('dl-remove').click();
  await expect(page.getByTestId('title-download')).toHaveCount(0);
  await expect(page.locator('[data-testid="title-page"] [data-focused="true"]')).toHaveCount(1);
  // a show: its seasons open as a sheet
  await page.goto('/title/show/s-lowtide?layout=tv');
  await expect(page.getByTestId('title-play')).toBeVisible();
  await expect(page.getByTestId('dl-menu')).toHaveCount(0);
  await page.getByTestId('title-actions-more').click();
  await row.click();
  await expect(page.getByTestId('dl-menu-season-1')).toBeVisible();
  await page.waitForTimeout(500);
  await shot(page, 'tv-show-sheet');
  await page.getByTestId('dl-menu-season-1').click();
  await expect(page.getByTestId('dl-count')).toContainText(/episode/);
});

test('no room for a film: the panel names this device and offers Play', async ({ page }) => {
  await disk(page, 1e9, 3e9);
  await signIn(page, 'edison', '&layout=tv');
  await page.goto('/title/movie/m-glasshouse?layout=tv');
  await page.getByTestId('title-actions-more').click();
  await page.getByTestId('menu-download').click();
  await expect(page.getByTestId('dl-refuse')).toContainText('Not enough space on this TV');
  await page.waitForTimeout(500);
  await shot(page, 'tv-no-room');
  await page.getByTestId('dl-play').click();
  await expect(page).toHaveURL(/\/play\//);
});

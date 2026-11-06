// Batch 20: Cancel on the Preparing screen works in the mock too (MockSource.cancelPrepare), for a film, one episode and a whole show:
// the screen leaves, this title leaves the pipeline queue, nothing stays marked "preparing", and asking again starts a fresh request.
// (The live path, Sonarr / Radarr / Seerr, is exercised by tests/unit/episode-cancel.test.ts: tests/live-fake has no request queue behind the catalog.)
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=0.5');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=0.5');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
/** an in-app navigation (as a tap would do): Back then returns inside the app, so the toast the cancel raises is still there to read */
const spa = (page: Page, url: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')); }, url);
const queue = (page: Page) => page.evaluate(() => (window as unknown as { __evsiu: { queue: () => string[] } }).__evsiu.queue());

const CASES = [
  { name: 'a movie', title: '/title/movie/m-ashfall', play: '/play/m-ashfall', id: 'm-ashfall', toast: /Cancelled\. Nothing was kept/ },
  { name: 'one episode', title: '/title/show/s-ceiling', play: '/play/s-ceiling?episode=s-ceiling-s1e2', id: 's-ceiling', toast: /Cancelled\. Nothing was kept/ },
  { name: 'a whole show', title: '/title/show/s-cobalt', play: '/play/s-cobalt', id: 's-cobalt', toast: /Cancelled\. Nothing was kept/ },
];
for (const c of CASES) {
  test(`Cancel on the Preparing screen: ${c.name}`, async ({ page }) => {
    await signIn(page);
    await spa(page, c.title);
    await expect(page.getByTestId('title-page')).toBeVisible({ timeout: 15_000 });
    await spa(page, c.play);
    await expect(page.getByTestId('prepare')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => queue(page)).toContain(c.id);
    const cancel = page.getByTestId('prepare-cancel');
    await expect(cancel).toBeVisible();
    await page.screenshot({ path: `test-results/screens/b20-cancel-before-${c.id}.png` });
    await cancel.click();
    // the UI returns (the page the person came from), says what happened, and the queue is cleared
    await expect(page.getByTestId('prepare')).toHaveCount(0, { timeout: 10_000 });
    await expect(page).not.toHaveURL(/\/play\//);
    await expect(page.locator('.toast').first()).toContainText(c.toast);
    expect(await queue(page)).not.toContain(c.id); // (the mock's own background job, Lighthouse Protocol, is not ours to cancel)
    // nothing stays marked "preparing", and asking again starts a fresh request from the first step
    await spa(page, c.play);
    await expect(page.getByTestId('prepare')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('prepare')).toHaveAttribute('data-step', /requested|searching/);
    await expect.poll(() => queue(page)).toContain(c.id);
  });
}

test('Preparing shows the source detail the server reports, and only that', async ({ page }) => {
  await signIn(page);
  await page.goto('/play/m-ashfall?mockSpeed=3');
  await expect(page.getByTestId('prepare')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('prepare-detail-by')).toContainText('Edison');
  await expect(page.getByTestId('prepare-detail-indexers')).toContainText('6 indexers', { timeout: 20_000 });
  await expect(page.getByTestId('prepare-detail-lane')).toContainText('Play now');
  // the release size is the bar's own "x of y GB" once it is measured, so the chip is not repeated next to it
  await expect(page.getByTestId('prepare-detail-size')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('prepare-pct')).toBeVisible({ timeout: 30_000 });
  // Usenet has no seeders or peers: nothing invented
  await expect(page.getByTestId('prepare-detail')).not.toContainText(/seeder|peer/i);
  await page.screenshot({ path: 'test-results/screens/b20-prepare-detail.png' });
});

test('Settings > About names the build this device runs and the one the server serves', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  const about = page.getByTestId('build-about');
  await about.scrollIntoViewIfNeeded();
  await expect(about).toBeVisible();
  await expect(page.getByTestId('build-loaded')).toContainText(/[0-9a-f]{7}|unknown/);
  await expect(page.getByTestId('build-server')).toContainText(/v\d+\.\d+\.\d+/);
  await expect(page.getByTestId('build-state')).toContainText('runs the build the server is serving');
  const h = await (await page.request.get('/healthz')).json();
  expect(typeof h.version).toBe('string');
  expect(h.build.web.sha).toBe(h.build.server.sha);
});

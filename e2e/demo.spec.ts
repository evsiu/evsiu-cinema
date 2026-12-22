// The single-file demo (dist-demo/index.html) must work from file:// with no server at all.
import { expect, test } from '@playwright/test';
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FILE = new URL('../dist-demo/index.html', import.meta.url);

test('single-file demo runs MockSource from file:// (hash router, inlined media)', async ({ page }) => {
  expect(existsSync(FILE)).toBe(true);
  // round 20: avatars are fetched from the BFF (nothing inlined). 0.17.26: 8.3 MB (7.4 MB of it the app script, ~1.9 MB inlined demo media)
  // 20 Dec 2026: 9.0 MB (Chromium 83 layout fallbacks for the Zidoo's web view + test mode, both lazy chunks the single file inlines)
  expect(statSync(FILE).size).toBeLessThan(9.5 * 1024 * 1024);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const requests: string[] = [];
  page.on('request', (r) => !r.url().startsWith('data:') && !r.url().startsWith('blob:') && requests.push(r.url()));
  await page.goto(pathToFileURL(FILE.pathname).href);
  await page.getByTestId('profile-guest').click();
  await expect(page.getByTestId('home')).toBeVisible();
  expect(await page.locator('[data-testid^="row-"]').count()).toBeGreaterThanOrEqual(8);
  expect(page.url()).toContain('#/');
  await page.goto(pathToFileURL(FILE.pathname).href + '#/play/m-tessellate');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 20_000 }).toBeGreaterThan(0.5);
  await page.screenshot({ path: 'test-results/screens/40-demo-file-player-1080.png' });
  // everything is inlined: the only non-data request is the HTML file itself
  expect(requests.filter((u) => !u.startsWith('file:'))).toEqual([]);
  expect(errors).toEqual([]);
});

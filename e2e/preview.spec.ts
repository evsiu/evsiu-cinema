// The demo must also work where chat apps and file viewers preview HTML: a sandboxed iframe with an opaque origin
// (about:srcdoc, no allow-same-origin → no History API, no storage) and a blob: URL. Regression for "the html is broken".
import { expect, test, type Frame, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const HTML = readFileSync(new URL('../dist-demo/index.html', import.meta.url), 'utf8');

async function walkThrough(page: Page, target: Page | Frame, errors: string[], shot: string) {
  await target.getByTestId('profile-guest').click();
  await expect(target.getByTestId('home')).toBeVisible({ timeout: 15_000 });
  expect(await target.locator('[data-testid^="row-"]').count()).toBeGreaterThanOrEqual(8);
  // open the first title from a row and start playback
  await target.locator('[data-testid^="row-"] a, [data-testid^="row-"] button').first().click();
  await expect(target.getByRole('button', { name: /^(Play|Resume)/ }).first()).toBeVisible({ timeout: 15_000 });
  await target.getByRole('button', { name: /^(Play|Resume)/ }).first().click();
  await expect
    .poll(() => target.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0), { timeout: 30_000 })
    .toBeGreaterThan(0.5);
  await page.screenshot({ path: `test-results/screens/${shot}` });
  expect(errors).toEqual([]);
}

for (const sandbox of ['allow-scripts', 'allow-scripts allow-same-origin']) {
  test(`demo works inside a sandboxed srcdoc iframe (sandbox="${sandbox}")`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(`<iframe id="f" sandbox="${sandbox}" style="position:fixed;inset:0;width:100%;height:100%;border:0"></iframe>`);
    await page.$eval('#f', (f, h) => ((f as HTMLIFrameElement).srcdoc = h), HTML);
    const handle = await page.waitForSelector('#f');
    const frame = (await handle.contentFrame())!;
    await walkThrough(page, frame, errors, `41-demo-preview-${sandbox.includes('same') ? 'same-origin' : 'opaque'}.png`);
  });
}

test('demo works from a blob: URL', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('about:blank');
  await page.evaluate((h) => {
    location.href = URL.createObjectURL(new Blob([h], { type: 'text/html' }));
  }, HTML);
  await page.waitForURL(/^blob:/);
  await walkThrough(page, page, errors, '42-demo-blob.png');
});

// Batch 9 · load-speed guards on the mock stack: index.html carries the right hints, the Player chunk is off the first-load path,
// Home does not shift (CLS <= 0.05), Settings > About shows the launch-speed line.
import http from 'node:http';
import { expect, test } from '@playwright/test';

/** a raw GET (Playwright's request fixture decodes the body and hides content-encoding) */
function raw(base: string, path: string, enc: string): Promise<{ headers: Record<string, string | string[] | undefined>; bytes: number }> {
  return new Promise((resolve, reject) => {
    http.get(new URL(path, base), { headers: { 'accept-encoding': enc } }, (res) => {
      let n = 0;
      res.on('data', (c: Buffer) => (n += c.length));
      res.on('end', () => resolve({ headers: res.headers, bytes: n }));
    }).on('error', reject);
  });
}

test('index.html: fonts preloaded, launch hint script async, Player not modulepreloaded, assets immutable and pre-compressed', async ({ request, baseURL }) => {
  const res = await request.get('/');
  const html = await res.text();
  expect(html).toMatch(/rel="preload" as="font"[^>]*jost-latin-300/);
  expect(html).toMatch(/<script src="\/assets\/boot-hints-[\w-]+\.js" async fetchpriority="high"><\/script>/);
  expect(html).not.toMatch(/modulepreload[^>]*Player-/);
  const entry = html.match(/<script type="module" crossorigin src="([^"]+)"/)![1]!;
  const js = await raw(baseURL!, entry, 'br');
  expect(js.headers['content-encoding']).toBe('br');
  expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  // build-time brotli q11: the entry chunk is well under its gzip size
  const gz = await raw(baseURL!, entry, 'gzip');
  expect(gz.headers['content-encoding']).toBe('gzip');
  expect(js.bytes).toBeLessThan(gz.bytes * 0.9);
  expect(js.bytes).toBeLessThan(215 * 1024);
});

test('Home: no layout shift, and Settings > About shows the launch-speed line', async ({ page }) => {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  if (await pin.count()) { await pin.fill('1234'); await page.getByTestId('pin-password-go').click(); }
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForTimeout(3000);
  const perf = await page.evaluate(() => (window as unknown as { __evsiu: { perf: () => { cls: number } } }).__evsiu.perf());
  expect(perf.cls).toBeLessThanOrEqual(0.05);
  await page.goto('/settings/about');
  await page.getByTestId('settings-details').click(); // diagnostics sit behind About > Device details
  await expect(page.getByTestId('perf-diag')).toContainText('Launch speed');
});

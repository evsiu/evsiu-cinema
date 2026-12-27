// The app's own code kept on a device can go bad (cut off, garbled). The kept copy was used at every start, so the app stayed on its start
// screen until the next release. The start-up check now fetches it anew after one reload that did not help (26 Dec 2026).
import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'allow' });

test('a garbled kept copy of the app mends itself; what is kept beside it stays', async ({ context }) => {
  test.setTimeout(90_000);
  let page = await context.newPage();
  await page.goto('/profiles');
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // now through the worker, which keeps the app's files
  await expect(page.getByTestId('profile-edison')).toBeVisible();
  const src = await page.evaluate(async () => {
    const url = document.querySelector<HTMLScriptElement>('script[type=module][src]')!.src;
    const shell = (await caches.keys()).find((k) => k !== 'evsiu-dl-v1')!;
    const kept = await caches.open(shell);
    await Promise.all((await kept.keys()).filter((q) => q.url === url).map((q) => kept.delete(q)));
    await kept.put(url, new Response('\u001f garbled (', { headers: { 'content-type': 'application/javascript' } }));
    await (await caches.open('evsiu-dl-v1')).put('/_dl/x/a.txt', new Response('saved'));
    return url;
  });
  // the next start (a page left open would use the good copy it still has in memory)
  await page.close();
  page = await context.newPage();
  await page.goto('/profiles');
  await expect(page.getByTestId('profile-edison')).toBeVisible({ timeout: 60_000 });
  const now = await page.evaluate(async (url) => ({ code: ((await (await caches.match(url))?.text()) ?? '').length, saved: await (await caches.match('/_dl/x/a.txt'))?.text(), page: !!(await caches.match('./index.html')) }), src);
  expect(now.code).toBeGreaterThan(1000);
  expect(now.saved).toBe('saved');
  expect(now.page).toBe(true);
});

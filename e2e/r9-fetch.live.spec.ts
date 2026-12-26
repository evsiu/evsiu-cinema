// Round 9 (Edison): nothing is fetched or requested just from opening or focusing a title. Against the real BFF
// (MODE=live, fake Jellyfin + Seerr): browsing Home, focusing cards and the hero, opening an On-demand title page and
// dwelling on its Play button make zero calls to /api/prewarm and /api/request; only pressing Play does.
import { expect, test, type Page } from '@playwright/test';

/** a title the fake library doesn't have: the BFF's detail answer, marked On demand (deterministic across the run) */
async function onDemand(page: Page, id: string) {
  await page.route(new RegExp(`/api/title/movie/${id}(\\?|$)`), async (route) => {
    const res = await route.fetch();
    const j = await res.json();
    return route.fulfill({ json: { ...j, id, availability: { state: 'ondemand' }, lanes: undefined } });
  });
}

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('opening and focusing titles makes zero /api/prewarm and /api/request calls; Play makes one request', async ({ page }) => {
  const hits: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (/^\/api\/(prewarm|request)(\/|$)/.test(u.pathname)) hits.push(`${r.method()} ${u.pathname}`);
  });
  await onDemand(page, 'tmdb-movie-900998');
  await signIn(page);
  // Home: hero dwell, then along a row (focus + dwell on several cards)
  await page.waitForTimeout(3500);
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight']) {
    await page.keyboard.press(k);
    await page.waitForTimeout(500);
  }
  // an On-demand title page, dwelling on Play
  await page.goto('/title/movie/tmdb-movie-900998');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByTestId('title-play')).toBeVisible();
  await expect(page.getByTestId('title-get')).toHaveCount(0);
  await page.getByTestId('title-play').hover();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(2000);
  expect(hits).toEqual([]);
  // pressing Play is the only thing that requests
  await page.getByTestId('title-play').click();
  await expect.poll(() => hits.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(hits.every((h) => !h.includes('prewarm'))).toBe(true);
});

test('Play on an On-demand title goes straight to Preparing: no "Get" step, no confirm dialog', async ({ page }) => {
  await onDemand(page, 'tmdb-movie-900997');
  await signIn(page);
  await page.goto('/title/movie/tmdb-movie-900997');
  await expect(page.getByTestId('title-get')).toHaveCount(0);
  // the title can be ready within a second, and then Preparing is gone again: write down everything it says while it is there
  await page.evaluate(() => {
    const said: string[] = ((window as unknown as { __said: string[] }).__said = []);
    const look = () => {
      if (document.querySelector('[data-testid="get-confirm"]')) said.push('get-confirm');
      const text = document.querySelector<HTMLElement>('[data-testid="prepare"]')?.innerText;
      if (text && text !== said[said.length - 1]) said.push(text);
    };
    new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  });
  const said = () => page.evaluate(() => (window as unknown as { __said: string[] }).__said);
  await page.getByTestId('title-play').click();
  await expect.poll(async () => (await said()).length, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  expect((await said()).filter((t) => t === 'get-confirm' || /download/i.test(t))).toEqual([]);
});

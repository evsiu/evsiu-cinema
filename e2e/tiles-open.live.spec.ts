// Every tile opens, and opens at once (24 Dec 2026: Crunchyroll sat on a grey page for 25 s on Edison's Zidoo, because the page waited for
// an extra list, its film series, that the server was still working out). Here that list never answers: no tile may wait for it.
import { expect, test, type Page } from '@playwright/test';
import { BRANDS, shelfBrands } from '../shared/catalog/brands';

async function signIn(page: Page) {
  await page.goto('/profiles?layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?layout=web');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-password').fill('1234');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('home')).toBeVisible();
}

/** every tile's own lists answer (the fake catalogue has too few titles for most of them), and its film series answer when `series` says so */
async function lists(page: Page, series: Promise<void> = new Promise(() => undefined)) {
  const items = (n: number) => Array.from({ length: 6 }, (_, i) => ({ title: { id: `m-${n + i}`, kind: 'movie', title: `Film ${n + i}`, year: 2020, genres: ['Drama'], overview: '', availability: 'findable', poster: { kind: 'proc', seed: `p${n + i}`, label: 'x', variant: 'poster' }, backdrop: { kind: 'proc', seed: `b${n + i}`, label: 'x', variant: 'backdrop' } } }));
  let n = 0;
  await page.route('**/api/collections/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    return route.fulfill({ json: { id, row: { id, title: id, layout: 'poster', items: items((n += 10)) }, partial: false, hasMore: false } });
  });
  await page.route('**/api/tiles/*/series', async (route) => {
    await series;
    await route.fulfill({ json: { rows: [{ id: 'series-1', title: 'Late Film Series', layout: 'poster', items: items(9000).slice(0, 3) }] } }).catch(() => undefined); // the test may be over
  });
}

const OPEN_MS = 8_000; // CI runs two servers and the browser on two cores; the page itself waits 0.9 s at most
const open = async (page: Page, id: string) => {
  await expect(page.getByTestId('brand-stage'), `${id} opens`).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByTestId('catalog-skeleton')).toHaveCount(0);
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first(), `${id} has rows`).toBeVisible();
};

test('each tile on Home opens while its film series are still being worked out, with no page errors', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  await lists(page);
  for (const { id } of shelfBrands()) {
    const tile = page.getByTestId(`brand-tile-${id}`);
    await tile.scrollIntoViewIfNeeded();
    await tile.click();
    await expect(page).toHaveURL(new RegExp(`/brand/${id}$`));
    await open(page, id);
    await page.goBack();
    await expect(page.getByTestId('home')).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('the tiles found by search or inside another tile open too', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page);
  await lists(page);
  const shelf = new Set(shelfBrands().map((b) => b.id));
  for (const { id } of BRANDS.filter((b) => !shelf.has(b.id))) {
    await page.goto(`/brand/${id}`);
    await open(page, id);
  }
});

test('Crunchyroll: film series that arrive late join at the end, and nothing on screen moves', async ({ page }) => {
  let answer!: () => void;
  const asked = new Promise<void>((r) => { answer = r; });
  await signIn(page);
  await lists(page, asked);
  await page.getByTestId('brand-tile-crunchyroll').scrollIntoViewIfNeeded();
  await page.getByTestId('brand-tile-crunchyroll').click();
  await open(page, 'crunchyroll');
  const ids = () => page.locator('[data-testid="brand-page"] [data-row-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-row-id')!));
  await expect.poll(async () => (await ids()).length).toBeGreaterThan(3);
  const before = await ids();
  answer();
  await expect.poll(async () => (await ids()).join(' ')).toContain('series-1');
  expect((await ids()).slice(0, before.length)).toEqual(before);
});

test('a tile whose lists are still being built keeps asking, and opens with them instead of saying it has nothing', async ({ page }) => {
  await signIn(page);
  await lists(page);
  const asked = new Map<string, number>();
  await page.route('**/api/collections/*', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    const n = (asked.get(id) ?? 0) + 1;
    asked.set(id, n);
    if (n === 1) return route.fulfill({ json: { id, row: null, partial: true, hasMore: true } });
    return route.fallback();
  });
  await page.goto('/brand/ghibli');
  await expect(page.locator('[data-testid="brand-page"] [data-row-id]').first()).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByTestId('brand-note')).toHaveCount(0);
});

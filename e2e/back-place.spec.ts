// Back puts the person where they were: the same row, the same title, at the same place on the screen (a friend, 26 Dec 2026: "when I hit back on
// the control it takes me to the top of the previously loaded page instead of to the list I was on, the lists are all scrolled randomly").
// The plain cases are in r43-position-restore.spec.ts; these are the ones that went wrong: a film longer than the place was remembered for, a
// press before a slow TV had put the page back, and the choices and the depth of a long list.
import { expect, test, type Page } from '@playwright/test';

type Nav = { setFocus(k: string): void; getCurrentFocusKey(): string; doesFocusableExist(k: string): boolean };
const key = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey());
const focusTo = async (page: Page, k: string) => {
  await expect.poll(() => page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.doesFocusableExist(x), k)).toBe(true);
  await page.evaluate((x) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(x), k);
  await expect.poll(() => key(page)).toBe(k);
};
/** what the ring is on, where it is on the screen, how far its row is moved */
const place = (page: Page) =>
  page.evaluate(() => {
    const k = (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey();
    const el = document.querySelector<HTMLElement>(`#main [data-fk="${k}"]`);
    const r = el?.getBoundingClientRect();
    return { key: k, item: el?.getAttribute('data-testid') ?? null, left: Math.round(r ? r.left + r.width / 2 : -1), top: Math.round(r ? r.top + r.height / 2 : -1), y: Math.round(scrollY) };
  });
async function settled(page: Page) {
  let prev = await place(page);
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(250);
    const now = await place(page);
    if (JSON.stringify(now) === JSON.stringify(prev)) return now;
    prev = now;
  }
  return prev;
}
type P = Awaited<ReturnType<typeof place>>;
function same(before: P, after: P) {
  expect(after.item, 'the same title').toBe(before.item);
  expect(Math.abs(after.left - before.left), `across: ${before.left} -> ${after.left}`).toBeLessThanOrEqual(24);
  expect(Math.abs(after.top - before.top), `down: ${before.top} -> ${after.top}`).toBeLessThanOrEqual(24);
}
const press = async (page: Page, k: string, n: number) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(k);
    await page.waitForTimeout(160);
  }
};
async function signIn(page: Page) {
  await page.addInitScript(() => {
    const now = Date.now;
    const w = window as unknown as { __later: number };
    w.__later = 0;
    Date.now = () => now() + w.__later;
  });
  await page.goto('/profiles?mockSpeed=6&layout=tv');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}
/** from the page's top down to a title in one of its rows */
async function walk(page: Page, down: number, right: number) {
  await press(page, 'ArrowDown', down);
  await press(page, 'ArrowRight', right);
  const at = await settled(page);
  expect(at.y).toBeGreaterThan(200);
  return at;
}
const open = async (page: Page) => {
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await expect(page.locator('[data-fk="TITLE-play"]')).toBeVisible();
  await page.waitForTimeout(600);
};

for (const [name, path, down, right] of [['Movies', '/movies', 5, 4], ['a tile', '/brand/marvel', 5, 4]] as const) {
  test(`${name}: two hours later (a film was watched) Back still returns to the same title`, async ({ page }) => {
    await signIn(page);
    await page.goto(path);
    await page.waitForTimeout(1500);
    const before = await walk(page, down, right);
    await open(page);
    await page.evaluate(() => void ((window as unknown as { __later: number }).__later = 125 * 60_000));
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect.poll(async () => (await place(page)).item).toBe(before.item);
    same(before, await settled(page));
  });
}

test('on a slow TV, a press right after Back moves on from the remembered title, not from the top of the page', async ({ page, context }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.waitForTimeout(1500);
  const before = await walk(page, 5, 2);
  await press(page, 'ArrowRight', 1);
  const next = await settled(page);
  await press(page, 'ArrowLeft', 1);
  same(before, await settled(page));
  await open(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/movies$/);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await place(page)).item, { timeout: 20_000 }).toBe(next.item);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  same(next, await settled(page));
});

test('on a slow TV, a move and OK right after the ring is back open the title they were made on', async ({ page, context }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.waitForTimeout(1500);
  const before = await walk(page, 5, 2);
  await open(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  // the presses are made in the page, in the very moment the ring lands
  await page.evaluate((k) => {
    const nav = (window as unknown as { __evsiuNav: Nav }).__evsiuNav;
    const press = (key: string, keyCode: number) => {
      for (const type of ['keydown', 'keyup']) document.body.dispatchEvent(new KeyboardEvent(type, { key, keyCode, bubbles: true, cancelable: true } as KeyboardEventInit));
    };
    const look = () => {
      if (nav.getCurrentFocusKey() !== k) return void setTimeout(look, 1);
      press('ArrowRight', 39);
      const moved = () => (nav.getCurrentFocusKey() === k ? void setTimeout(moved, 1) : press('Enter', 13));
      moved();
    };
    look();
  }, before.key);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/title\/movie\/pop-m-wicked-for-good-2025$/, { timeout: 20_000 });
});

test('after Back the page can be scrolled at once: it is not pulled back to the title', async ({ page }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.waitForTimeout(1500);
  const before = await walk(page, 3, 1);
  await open(page);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/movies$/);
  await expect.poll(async () => (await place(page)).item).toBe(before.item);
  same(before, await settled(page));
  await page.waitForTimeout(600);
  // not a key, a wheel or a touch: the scroll bar, Page Down. The rows it brings in change the page's height
  await page.evaluate(() => window.scrollBy(0, 1800));
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(before.y + 1000);
  await page.waitForTimeout(2500);
  expect(Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThanOrEqual(24);
});

test('a collection keeps its view and its place', async ({ page }) => {
  await signIn(page);
  await page.goto('/collections/feel-good');
  await expect(page.locator('[data-fk="CURATED-sort-new"]')).toBeVisible();
  await focusTo(page, 'CURATED-sort-new');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('curated-sort-new')).toHaveClass(/\bon\b/);
  await page.waitForTimeout(500);
  await press(page, 'ArrowDown', 1);
  const before = await settled(page);
  expect(before.item).toMatch(/^card-/);
  await open(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('curated-sort-new')).toHaveClass(/\bon\b/);
  await expect.poll(async () => (await place(page)).item).toBe(before.item);
  same(before, await settled(page));
});

test('a related collection opens as a page of its own, and Back returns to the first one as it was left', async ({ page }) => {
  await signIn(page);
  await page.goto('/collections/feel-good');
  await expect(page.locator('[data-fk="CURATED-sort-new"]')).toBeVisible();
  await focusTo(page, 'CURATED-sort-new');
  await page.keyboard.press('Enter');
  await focusTo(page, 'CURATED-more-1');
  const before = await settled(page);
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/feel-good/);
  await expect(page.getByTestId('curated-sort-new')).not.toHaveClass(/\bon\b/);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/feel-good/);
  await expect(page.getByTestId('curated-sort-new')).toHaveClass(/\bon\b/);
  await expect.poll(async () => (await place(page)).item).toBe(before.item);
  same(before, await settled(page));
});

test('a theme list keeps its filters and its place', async ({ page }) => {
  await signIn(page);
  await page.goto('/theme/reality');
  await focusTo(page, 'THF-kind-show');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  await press(page, 'ArrowDown', 3);
  const before = await settled(page);
  expect(before.item).toMatch(/^card-/);
  await open(page);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/theme\/reality/);
  await expect(page.locator('[data-fk="THF-kind-show"]')).toHaveClass(/\b(on|active)\b/);
  await expect.poll(async () => (await place(page)).item).toBe(before.item);
  same(before, await settled(page));
});

test('a person: what was picked in the filmography is still picked', async ({ page }) => {
  await signIn(page);
  await page.goto('/person/p-elias');
  await focusTo(page, 'PS-KIND');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('person-kind')).toContainText('Movies');
  await expect(page.getByTestId('person-kind')).not.toContainText('shows');
  await focusTo(page, 'PC-1');
  const before = await settled(page);
  await open(page);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/person\//);
  await expect(page.getByTestId('person-kind')).not.toContainText('shows');
  await expect.poll(async () => (await place(page)).item).toBe(before.item);
  same(before, await settled(page));
});

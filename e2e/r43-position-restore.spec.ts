// Round 43: saving / restoring the D-pad cursor and the scroll position on every navigation path (docs/position-restore-audit.md).
// Each test sets up a position (page scroll, a horizontally scrolled rail, a focused tile, a page's own selection), leaves the page
// (open something / switch tab / Back key / history Back) and checks that coming back with Back puts all of it back, and that a tab
// press starts the page fresh (15 Dec 2026). Each test also prints one
// `POS|<name>|<json>` line (before / after) so the audit matrix can be rebuilt from the run output.
import { expect, test, type Page } from '@playwright/test';


async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6');
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
}

type Nav = { setFocus(k: string): void; getCurrentFocusKey(): string; doesFocusableExist(k: string): boolean };
const focusTo = (page: Page, key: string) => page.evaluate((k) => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.setFocus(k), key);

/** page scroll, focused key, and every horizontally scrolled rail (named by the key prefix of its first card) */
async function st(page: Page) {
  return page.evaluate(() => {
    const nav = (window as unknown as { __evsiuNav: Nav }).__evsiuNav;
    const rails: Record<string, number> = {};
    document.querySelectorAll<HTMLElement>('.row-track, .tl-rail, .sx-ticker, .ld-grid').forEach((el) => {
      if (el.scrollLeft < 2) return;
      const fk = el.querySelector('[data-fk]')?.getAttribute('data-fk') ?? el.closest('[data-fk]')?.getAttribute('data-fk') ?? el.className;
      rails[fk.replace(/-\d+$/, '')] = Math.round(el.scrollLeft);
    });
    return { path: location.pathname + location.search, y: Math.round(window.scrollY), focus: nav.getCurrentFocusKey(), rails };
  });
}
type S = Awaited<ReturnType<typeof st>>;

/** the state once it has stopped moving (smooth scroll, a rail easing, late-mounting rows): two reads 250 ms apart agree. A fixed sleep before the
 * "before" snapshot was the flake: on a loaded machine the page was still settling and the snapshot was taken mid-motion. */
async function settled(page: Page, tries = 24): Promise<S> {
  let prev = await st(page);
  for (let i = 0; i < tries; i++) {
    await page.waitForTimeout(250);
    const cur = await st(page);
    if (JSON.stringify(cur) === JSON.stringify(prev)) return cur;
    prev = cur;
  }
  return prev;
}

async function railLeft(page: Page, sel: string): Promise<number> {
  return page.evaluate((s) => Math.round((document.querySelector(s) as HTMLElement | null)?.scrollLeft ?? -1), sel);
}

async function press(page: Page, key: string, n: number, gap = 60) {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press(key);
    if (gap) await page.waitForTimeout(gap);
  }
}

/** leave via the in-app Back key (Escape; the player needs up to three) or the browser history, wait for the page, let the restore settle */
async function back(page: Page, how: 'key' | 'history', expectUrl: RegExp) {
  if (how === 'history') await page.goBack();
  else for (let i = 0; i < 4 && !expectUrl.test(page.url()); i++) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(350);
  }
  await expect(page).toHaveURL(expectUrl);
  await page.waitForTimeout(2300);
}

function report(name: string, before: unknown, after: unknown) {
  console.log(`POS|${name}|${JSON.stringify({ before, after })}`);
}
const near = (a: number, b: number, tol = 12) => Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 0.01);

function sameState(before: S, after: S) {
  expect(after.focus).toBe(before.focus);
  expect(near(after.y, before.y), `page scroll ${before.y} -> ${after.y}`).toBe(true);
  for (const [k, v] of Object.entries(before.rails)) expect(near(after.rails[k] ?? 0, v, 24), `rail ${k} ${v} -> ${after.rails[k] ?? 0}`).toBe(true);
}

for (const how of ['history', 'key'] as const) {
  test(`title episodes: scroll the episode rail + page, play an episode, Back (${how}) restores season, rail, focus and scroll`, async ({ page }) => {
    await signIn(page);
    await page.goto('/title/show/s-harbor');
    await expect(page.getByTestId('section-episodes')).toBeVisible();
    await focusTo(page, 'EP-1-0');
    await press(page, 'ArrowRight', 6);
    await expect.poll(() => railLeft(page, '.episodes-track')).toBeGreaterThan(100);
    const before = await settled(page);
    expect(before.focus).toBe('EP-1-6');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/play\//);
    await page.waitForTimeout(900);
    await back(page, how, /\/title\/show\/s-harbor/);
    const after = await st(page);
    report(`title-episodes-play-back-${how}`, before, after);
    sameState(before, after);
  });
}

test('title: season 2 selected, deep in its episodes, open an episode, Back restores the season', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-harbor');
  await expect(page.getByTestId('section-episodes')).toBeVisible();
  await focusTo(page, 'SEASONS-btn');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await focusTo(page, 'SEASONMENU-2');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  await focusTo(page, 'EP-2-0');
  await press(page, 'ArrowRight', 5);
  const before = await settled(page);
  expect(before.focus).toBe('EP-2-5');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/play\//);
  await page.waitForTimeout(800);
  await back(page, 'history', /\/title\/show\/s-harbor/);
  const after = await st(page);
  report('title-season2-episode-back', before, after);
  sameState(before, after);
});

test('title: scroll down to a lower rail, open a related title, Back restores page scroll, rail and focus', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/movie/m-meridian');
  await expect(page.getByTestId('section-more')).toBeVisible();
  // the section shows before its cards exist: wait for the first card, then focus it and confirm the focus took (a focus request for a key that is not mounted yet is dropped, which made this flaky)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.doesFocusableExist('MORE-5'))).toBe(true);
  await expect.poll(async () => { await focusTo(page, 'MORE-0'); return page.evaluate(() => (window as unknown as { __evsiuNav: Nav }).__evsiuNav.getCurrentFocusKey()); }, { intervals: [200, 300, 500] }).toBe('MORE-0');
  await press(page, 'ArrowRight', 5);
  const before = await settled(page);
  expect(before.focus).toBe('MORE-5');
  expect(before.y).toBeGreaterThan(200);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\/(movie|show)\/(?!m-meridian)/);
  await page.waitForTimeout(900);
  await back(page, 'history', /\/title\/movie\/m-meridian/);
  const after = await st(page);
  report('title-related-back', before, after);
  sameState(before, after);
});

test('home: scroll down, move along a row, open a title, Back restores row offset, focus and page scroll', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  // Down to the first catalog row (past the hero, the Seasons row and the brand row: Right at the end of a shelf row stays put, so the rail
  // to walk along is a catalog row, not a shelf)
  for (let i = 0; i < 8 && !(await st(page)).focus.startsWith('ROW-trending'); i++) await press(page, 'ArrowDown', 1, 160); // (Up Next resumes playback on Enter, My List is short)
  await press(page, 'ArrowRight', 9, 80);
  const before = await settled(page);
  expect(before.y).toBeGreaterThan(100);
  expect(Object.keys(before.rails).length).toBeGreaterThan(0);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await page.waitForTimeout(900);
  await back(page, 'key', /^http:\/\/[^/]+\/$/);
  const after = await st(page);
  report('home-row-open-back', before, after);
  sameState(before, after);
});

test('tabs: Home (scrolled, rail moved) -> Live -> browser Back returns to the same state', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  await press(page, 'ArrowDown', 3, 140);
  await press(page, 'ArrowRight', 6, 80);
  const before = await settled(page);
  expect(before.y).toBeGreaterThan(50);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live/);
  await page.waitForTimeout(1000);
  await back(page, 'history', /^http:\/\/[^/]+\/$/);
  const after = await st(page);
  report('tabs-home-live-back', before, after);
  sameState(before, after);
});

// 15 Dec 2026 (Edison): a tab press opens its page fresh; only Back puts a page back the way it was left (web/src/nav/tabs.ts)
test('tabs: Home (scrolled, rail moved) -> Live -> Home tab starts Home fresh', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  await press(page, 'ArrowDown', 3, 140);
  await press(page, 'ArrowRight', 6, 80);
  const before = await settled(page);
  expect(before.y).toBeGreaterThan(50);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live/);
  await page.waitForTimeout(1000);
  await page.getByTestId('tab-home').click();
  await expect(page).toHaveURL(/^http:\/\/[^/]+\/$/);
  await page.waitForTimeout(2300);
  const after = await st(page);
  report('tabs-home-live-home', before, after);
  expect(after.y).toBe(0);
  expect(after.rails).toEqual({});
});

test('tabs: Movies -> My List -> Movies via the top bar with the D-pad (focus on the tab) starts Movies fresh', async ({ page }) => {
  await signIn(page);
  await page.goto('/movies');
  await page.waitForTimeout(1200);
  await press(page, 'ArrowDown', 3, 140);
  await press(page, 'ArrowRight', 4, 80);
  const before = await settled(page);
  expect(before.y).toBeGreaterThan(50);
  await focusTo(page, 'TAB-My List');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/mylist/);
  await page.waitForTimeout(900);
  await focusTo(page, 'TAB-Movies');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/movies/);
  await page.waitForTimeout(2300);
  const after = await st(page);
  report('tabs-movies-mylist-movies', before, after);
  expect(after.y).toBe(0);
  expect(after.rails).toEqual({});
});

test('held D-pad: a held Down, a tab hop, then Back keeps the cursor row and its place on the screen', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  for (let i = 0; i < 24; i++) {
    await page.keyboard.down('ArrowDown');
    await page.waitForTimeout(30);
  }
  await page.keyboard.up('ArrowDown');
  await page.waitForTimeout(900);
  const before = await st(page);
  expect(before.focus).toMatch(/^ROW-|^BRAND|^SEASON|^COLL|^LANE/);
  // the rows above are placeholders after Back: each must take exactly the room of the built row, or the card lands lower on the screen
  const cardTop = () => page.evaluate(() => Math.round(document.querySelector('[data-focused="true"]')!.getBoundingClientRect().top));
  const topBefore = await cardTop();
  await page.getByTestId('tab-shows').click();
  await expect(page).toHaveURL(/\/shows/);
  await page.waitForTimeout(800);
  await back(page, 'history', /^http:\/\/[^/]+\/$/);
  // the cursor may be on a lazily mounted collection lane that only mounts after the scroll is restored (it fetches, then renders):
  // the restore keeps trying while the page is still growing (up to 6 s), so wait for it rather than sampling at a fixed time
  await expect.poll(async () => (await st(page)).focus, { timeout: 6000, intervals: [200] }).toBe(before.focus);
  const after = await st(page);
  report('held-down-tab-roundtrip', before, after);
  sameState(before, after);
  expect(Math.abs((await cardTop()) - topBefore), 'the card is where it was on the screen').toBeLessThanOrEqual(12);
});

test('browse: scroll the grid, open a title, Back lands on the same card and scroll', async ({ page }) => {
  await signIn(page);
  await page.goto('/browse?kind=movie');
  await page.waitForTimeout(1500);
  await focusTo(page, 'BROWSE-0');
  await press(page, 'ArrowDown', 6, 120);
  const before = await settled(page);
  expect(before.y).toBeGreaterThan(100);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await page.waitForTimeout(900);
  await back(page, 'history', /\/browse/);
  const after = await st(page);
  report('browse-grid-open-back', before, after);
  sameState(before, after);
});

test('search: results for a query, focus a result, open it, Back restores query, results and focus', async ({ page }) => {
  await signIn(page);
  await page.goto('/search?q=the');
  await page.waitForTimeout(1800);
  const keys = await page.evaluate(() => [...document.querySelectorAll('[data-fk]')].map((e) => e.getAttribute('data-fk')!).filter((k) => /^(SR|RES|RESULT|HIT|SEARCH)/i.test(k) || /-\d+$/.test(k)));
  const target = keys.find((k) => /^(RES|SR|HIT|RESULT|MOVIES|SHOWS|TITLES)/i.test(k) && /-3$/.test(k)) ?? keys.find((k) => /-3$/.test(k) && !k.startsWith('KEY'));
  expect(target, `result keys: ${keys.slice(0, 30).join(',')}`).toBeTruthy();
  await focusTo(page, target!);
  await page.waitForTimeout(700);
  const before = { ...(await st(page)), q: await page.evaluate(() => (document.querySelector('input') as HTMLInputElement | null)?.value ?? '') };
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await page.waitForTimeout(900);
  await back(page, 'history', /\/search/);
  const after = { ...(await st(page)), q: await page.evaluate(() => (document.querySelector('input') as HTMLInputElement | null)?.value ?? '') };
  report('search-open-back', before, after);
  expect(after.q).toBe(before.q);
  sameState(before, after);
});

test('sports hub: scroll, focus a tile, open it, Back restores focus and scroll', async ({ page }) => {
  await signIn(page);
  await page.goto('/sports');
  await page.waitForTimeout(1800);
  await focusTo(page, 'HB-3'); // (the hub's live band cards: HB-n; they were SW-n tiles before the Home redesign)
  await page.keyboard.press('ArrowLeft'); // a key press: the focus ring / scroll-into-view behave as with a remote
  await page.waitForTimeout(900);
  const before = await st(page);
  expect(before.focus).toMatch(/^HB-/);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  expect(new URL(page.url()).pathname).not.toBe('/sports');
  await back(page, 'history', /\/sports$/);
  const after = await st(page);
  report('sports-hub-open-back', before, after);
  sameState(before, after);
});

test('live: channels tab, a lower channel focused, leave to Home and come back through the tab bar starts Live fresh (Guide, top)', async ({ page }) => {
  await signIn(page);
  await page.goto('/live/channels');
  await page.waitForTimeout(1800);
  const keys = await page.evaluate(() => [...document.querySelectorAll('[data-fk]')].map((e) => e.getAttribute('data-fk')!).filter((k) => /^CHT-\d+$/.test(k)));
  expect(keys.length).toBeGreaterThan(6);
  await focusTo(page, 'CHT-0');
  await press(page, 'ArrowDown', 6, 120);
  const before = await settled(page);
  await page.getByTestId('tab-home').click();
  await page.waitForTimeout(1000);
  await page.getByTestId('tab-live').click();
  await expect(page).toHaveURL(/\/live$/);
  await page.waitForTimeout(2300);
  const after = await st(page);
  report('live-channels-tab-roundtrip', before, after);
  await expect(page.getByTestId('live-tab-guide')).toHaveClass(/\bon\b/);
  expect(after.y).toBe(0);
});

test('brand page: scroll + rail + focus survive opening a title and Back', async ({ page }) => {
  await signIn(page);
  await page.goto('/brand/disney');
  await page.waitForTimeout(1800);
  // the brand page now opens on its sub-tile family row; go to a title rail (Popular) and along it
  await focusTo(page, 'ROW-facet-popular-0');
  await page.waitForTimeout(500);
  await press(page, 'ArrowRight', 12, 80);
  const before = await settled(page);
  expect(Object.keys(before.rails).length).toBeGreaterThan(0);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
  const opened = /\/title\//.test(page.url());
  expect(opened, page.url()).toBe(true);
  await back(page, 'history', /\/brand\//);
  const after = await st(page);
  report('brand-open-back', before, after);
  sameState(before, after);
});

test('settings: a lower setting focused (page scrolled), leave and come back with history Back', async ({ page }) => {
  await signIn(page);
  // a short window, so the Playback page's Previews rows sit below the fold
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/settings/playback');
  await page.waitForTimeout(1200);
  await focusTo(page, 'SET-previewVolumeMode');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(900);
  const before = await st(page);
  expect(before.y).toBeGreaterThan(100);
  await page.getByTestId('tab-mylist').click();
  await page.waitForTimeout(800);
  await page.goBack();
  await page.waitForTimeout(2300);
  const after = await st(page);
  report('settings-leave-back', before, after);
  sameState(before, after);
});

test('a forward navigation to a new page starts fresh (top of the page, its own initial focus)', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  await page.getByTestId('row-mylist').scrollIntoViewIfNeeded(); // My List sits below the charts (row order, 12 Dec 2026): mount it first
  await expect(page.locator('[data-fk="ROW-mylist-0"]')).toHaveCount(1);
  await focusTo(page, 'ROW-mylist-0'); // Home opens on Up Next, whose tiles play; My List tiles open the title page
  await press(page, 'ArrowRight', 1, 80);
  await page.waitForTimeout(600);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/title\//);
  await page.waitForTimeout(1500);
  const s = await st(page);
  report('fresh-title-from-home', null, s);
  expect(s.y).toBe(0);
  expect(s.focus).toBe('TITLE-play');
});

test('stale content: a remembered cursor / scroll beyond what the page has now lands on the nearest valid place', async ({ page }) => {
  await signIn(page);
  await page.goto('/title/show/s-harbor');
  await expect(page.getByTestId('section-episodes')).toBeVisible();
  await focusTo(page, 'EP-1-3');
  await page.waitForTimeout(900);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/play\//);
  await page.waitForTimeout(800);
  // the title lost episodes and shrank since: the snapshot points past the end of both
  await page.evaluate(() => {
    const pos = (window as unknown as { __evsiuPos: { store: { keys(): string[]; get(k: string): { focus: string | null; item?: string; y: number; scrollers: Record<string, number[]> } | undefined } } }).__evsiuPos;
    for (const k of pos.store.keys()) {
      const sn = pos.store.get(k);
      if (sn && sn.focus === 'EP-1-3') {
        sn.focus = 'EP-1-99';
        sn.item = 'episode-99'; // (the episode itself is gone too: one that only moved is followed, e2e/back-place.live.spec.ts)
        sn.y = 99999;
        for (const id of Object.keys(sn.scrollers)) sn.scrollers[id] = [99999, 0];
      }
    }
  });
  await back(page, 'history', /\/title\/show\/s-harbor/);
  const s = await st(page);
  const info = await page.evaluate(() => ({ max: document.documentElement.scrollHeight - innerHeight, last: document.querySelectorAll('[data-fk^="EP-1-"]').length - 1 }));
  report('stale-snapshot-clamped', { want: 'EP-1-99' }, { ...s, ...info });
  expect(s.focus).toBe(`EP-1-${info.last}`);
  expect(s.y).toBeLessThanOrEqual(info.max + 1);
  expect(s.y).toBeGreaterThan(0);
});

test('another profile starts clean: nothing of the previous profile\'s positions is restored', async ({ page }) => {
  await signIn(page);
  await page.waitForTimeout(800);
  await press(page, 'ArrowDown', 3, 140);
  await page.waitForTimeout(700);
  expect((await st(page)).y).toBeGreaterThan(50);
  await page.getByTestId('avatar').click();
  await expect(page).toHaveURL(/\/profiles/);
  await page.getByTestId('profile-kids').click();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.waitForTimeout(1500);
  const s = await st(page);
  report('profile-switch-home', null, s);
  expect(s.y).toBe(0);
  const kept = await page.evaluate(() => (window as unknown as { __evsiuPos: { store: { size: number } } }).__evsiuPos.store.size);
  expect(kept).toBeLessThanOrEqual(2);
});

// "It's already out": a title or episode whose listed date is wrong can be corrected, on a phone, with a mouse and with a remote
import { expect, test, type Page } from '@playwright/test';

async function open(page: Page, odd: (t: Record<string, unknown>) => Record<string, unknown>, answer: unknown, url: string) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  await pin.waitFor({ timeout: 4000 }).then(async () => { await pin.fill('1234'); await page.keyboard.press('Enter'); }, () => undefined);
  await expect(page.getByTestId('home')).toBeVisible();
  const asked: unknown[] = [];
  await page.route('**/api/title/**', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: odd(await res.json()) }); });
  await page.route('**/api/mark-out', async (r) => { asked.push(r.request().postDataJSON()); await r.fulfill({ json: answer }); });
  await page.goto(url);
  await expect(page.getByTestId('title-page')).toBeVisible();
  return asked;
}
const film = (unreleased: Record<string, unknown>) => (t: Record<string, unknown>) => ({ ...t, availability: { state: 'ondemand' }, unreleased });
const FILM = '/title/movie/tmdb-movie-900001';

test('a film with a wrong date: one press opens the waiting screen', async ({ page }) => {
  const asked = await open(page, film({ label: 'Not released yet — Sep 28, 2031', until: '2031-09-28', canMark: true }), { out: true }, FILM);
  await page.getByTestId('title-mark-out').click();
  await expect(page).toHaveURL(/\/play\/tmdb-movie-900001/);
  expect(asked).toEqual([{ titleId: 'tmdb-movie-900001' }]);
});

test('a film the sources agree is not out: no button', async ({ page }) => {
  await open(page, film({ label: 'Not released yet — Sep 28, 2031', until: '2031-09-28' }), {}, FILM);
  await expect(page.getByTestId('title-unreleased')).toHaveText(/Not released yet/);
  await expect(page.getByTestId('title-mark-out')).toHaveCount(0);
});

test('the server refuses: its reason is shown and the page stays', async ({ page }) => {
  await open(page, film({ label: 'Not released yet', canMark: true }), { out: false, message: 'Still only in cinemas' }, FILM);
  await page.getByTestId('title-mark-out').click();
  await expect(page.getByText('Still only in cinemas')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(FILM));
});

for (const [name, viewport, q] of [['a phone', { width: 360, height: 740 }, ''], ['an iPad', { width: 820, height: 1180 }, ''], ['a desktop', { width: 1920, height: 1080 }, ''], ['a TV', { width: 960, height: 540 }, '?layout=tv']] as const) {
  test(`fits ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, film({ label: 'Not released yet — Sep 28, 2031', until: '2031-09-28', canMark: true }), {}, FILM + q);
    await expect(page.getByTestId('title-mark-out')).toBeVisible();
    await page.waitForTimeout(900); // the page's own fade
    // the greyed Play never spills out of its shape, however long the date is
    expect(await page.getByTestId('title-play').evaluate((e) => { const w = e.querySelector('.play-word')!.getBoundingClientRect(); const b = e.getBoundingClientRect(); return w.left >= b.left && w.right <= b.right; })).toBe(true);
    await page.screenshot({ path: test.info().outputPath('mark-out.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

const SHOW = '/title/show/tmdb-tv-900101';
/** the episode Play would start is the one that is not out */
test('a show whose next episode is not out fits every width, with the button beside Play', async ({ page }) => {
  await open(page, (t) => { show(t); if (t.title) t.nextEpisodeId = 'tmdbep-900101-1-2'; return t; }, {}, SHOW);
  for (const [width, height] of [[360, 740], [820, 1180], [1920, 1080]] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByTestId('title-mark-out')).toBeVisible();
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${width} px`).toBe(true);
  }
});

/** its second listed episode is not out by its date */
const show = (t: Record<string, unknown>) => {
  const ep = (n: number, x: Record<string, unknown>) => ({ id: `tmdbep-900101-1-${n}`, showId: 'tmdb-tv-900101', season: 1, number: n, title: `Part ${n}`, overview: '', runtimeMin: 40, still: { kind: 'proc', seed: `s${n}`, label: `Part ${n}`, variant: 'still' }, ...x });
  const state = { availability: { state: 'ondemand' } };
  if (t.title) Object.assign(t, { ...state, nextEpisodeId: 'tmdbep-900101-1-1', seasons: [{ number: 1, name: 'Season 1', ...state, episodes: [ep(1, { ...state, airDate: '2024-01-01' }), ep(2, { ...state, airDate: '2031-09-28', unreleased: { label: 'Not released yet — Sep 28, 2031', until: '2031-09-28', canMark: true } })] }] });
  return t;
};

test('an episode: a button beside it with a mouse', async ({ page }) => {
  const asked = await open(page, show, { out: true }, SHOW);
  await page.getByTestId('ep-mark-out-1-2').click();
  await expect(page).toHaveURL(/\/play\/tmdb-tv-900101/);
  expect(asked).toEqual([{ titleId: 'tmdb-tv-900101', episodeId: 'tmdbep-900101-1-2' }]);
});

test('an episode with a remote: OK says where the correction is, holding OK offers it', async ({ page }) => {
  await open(page, show, { out: true }, `${SHOW}?layout=tv`);
  const tile = page.getByTestId('episode-1-2');
  const k = await tile.getAttribute('data-fk');
  await expect.poll(async () => { await page.evaluate((x) => (window as unknown as { __evsiuNav: { setFocus(k: string): void } }).__evsiuNav.setFocus(x!), k); return tile.getAttribute('data-focused'); }).toBe('true');
  await page.waitForTimeout(450);
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Hold OK if it’s already out/)).toBeVisible();
  await expect(page.getByTestId('ep-mark-out-1-2')).toHaveCount(0);
  await page.keyboard.down('Enter');
  for (let i = 0; i < 16; i++) { await page.waitForTimeout(40); await page.keyboard.down('Enter'); }
  await page.keyboard.up('Enter');
  await expect(page.getByTestId('episode-mark-out')).toBeVisible();
  await page.waitForTimeout(250);
  await page.screenshot({ path: test.info().outputPath('hold.png') });
  await page.getByTestId('episode-mark-out').evaluate((e) => (e as HTMLElement).click());
  await expect(page).toHaveURL(/\/play\/tmdb-tv-900101/);
});

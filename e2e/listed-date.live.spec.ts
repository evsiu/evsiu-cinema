// A date that can't be trusted: Play works as usual and the listed day is only small text; a date nobody disputes still greys Play
import { expect, test, type Page } from '@playwright/test';

// a title request may still be on its way when a test ends: its answer no longer matters
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

async function open(page: Page, odd: (t: Record<string, unknown>) => Record<string, unknown>, url: string) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  await pin.waitFor({ timeout: 4000 }).then(async () => { await pin.fill('1234'); await page.keyboard.press('Enter'); }, () => undefined);
  await expect(page.getByTestId('home')).toBeVisible();
  await page.route('**/api/title/**', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: odd(await res.json()) }); });
  await page.goto(url);
  await expect(page.getByTestId('title-page')).toBeVisible();
}
const film = (x: Record<string, unknown>) => (t: Record<string, unknown>) => ({ ...t, availability: { state: 'ondemand' }, unreleased: undefined, ...x });
const FILM = '/title/movie/tmdb-movie-900001';
const SHOW = '/title/show/tmdb-tv-900101';

// the page may be asking for its title again when a test ends: that answer has nobody left to go to
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [name, viewport, q] of [['a phone', { width: 360, height: 740 }, ''], ['an iPad', { width: 820, height: 1180 }, ''], ['a desktop', { width: 1920, height: 1080 }, ''], ['a TV', { width: 960, height: 540 }, '?layout=tv']] as const) {
  test(`a film with a doubtful date on ${name}: the day is small text and Play plays`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, film({ listed: '2031-09-28' }), FILM + q);
    await expect(page.getByTestId('title-listed')).toHaveText('Listed for Sep 28, 2031');
    const text = (await page.getByTestId('title-listed').boundingBox())!;
    expect(text.x >= 0 && text.x + text.width <= viewport.width).toBe(true);
    await page.getByTestId('title-play').click();
    await expect(page).toHaveURL(/\/play\/tmdb-movie-900001/);
  });
}

test('a date nobody disputes: Play stays greyed, and the long date fits its button', async ({ page }) => {
  await open(page, film({ unreleased: { label: 'Not released yet — Sep 28, 2031', until: '2031-09-28' } }), FILM);
  await expect(page.getByTestId('title-play')).toHaveText('Coming Sep 28, 2031');
  // the day is said once on the page's top (Edison, 28 Dec 2026)
  expect((await page.locator('.title-hero').innerText()).match(/Sep 28|not released/gi)).toEqual(['Sep 28']);
  await expect(page.getByTestId('title-listed')).toHaveCount(0);
  expect(await page.getByTestId('title-play').evaluate((e) => { const w = e.querySelector('.play-word')!.getBoundingClientRect(); const b = e.getBoundingClientRect(); return w.left >= b.left && w.right <= b.right; })).toBe(true);
  await page.getByTestId('title-play').click({ force: true });
  await expect(page).toHaveURL(new RegExp(FILM));
});

test('an episode with a doubtful date plays from its tile; one that is not out does not', async ({ page }) => {
  await open(page, (t) => {
    const state = { availability: { state: 'ondemand' } };
    const ep = (n: number, x: Record<string, unknown>) => ({ id: `tmdbep-900101-1-${n}`, showId: 'tmdb-tv-900101', season: 1, number: n, title: `Part ${n}`, overview: '', runtimeMin: 40, still: { kind: 'proc', seed: `s${n}`, label: `Part ${n}`, variant: 'still' }, ...state, ...x });
    if (t.title) Object.assign(t, { ...state, nextEpisodeId: 'tmdbep-900101-1-1', seasons: [{ number: 1, name: 'Season 1', ...state, episodes: [ep(1, { airDate: '2031-09-28', listed: '2031-09-28' }), ep(2, { airDate: '2024-01-08' }), ep(3, { airDate: '2031-10-05', unreleased: { label: 'Not released yet — Oct 5, 2031', until: '2031-10-05' } })] }] });
    return t;
  }, SHOW);
  await expect(page.getByTestId('episode-listed-1-1')).toHaveText('Listed for Sep 28, 2031');
  await expect(page.getByTestId('episode-soon-1-3')).toBeVisible();
  await page.getByTestId('episode-1-3').click({ force: true });
  await expect(page).toHaveURL(new RegExp(SHOW));
  await page.getByTestId('episode-1-1').click();
  await expect(page).toHaveURL(/\/play\/tmdb-tv-900101/);
});

test('the waiting screen of a film that is not out says the day once and asks nobody to watch steps that are not running', async ({ page }) => {
  const event = { step: 'requested', stage: 'not-released', message: 'Not released yet — Sep 28, 2031', progress: 0.1 };
  await open(page, (t) => t, FILM);
  // answered here: a real request would stay on the shared fake server, and later tests (live.spec's Ashfall) would see its film arrive
  await page.route('**/api/request', (r) => r.fulfill({ json: { titleId: 'tmdb-movie-960005', availability: { state: 'preparing' }, event } }));
  await page.route('**/api/status/**', (r) => r.fulfill({ json: { titleId: 'x', availability: { state: 'preparing' }, event } }));
  await page.goto('/play/tmdb-movie-960005');
  await expect(page.getByTestId('prepare')).toHaveAttribute('data-verdict', 'not-released');
  expect((await page.getByTestId('prepare').innerText()).match(/Sep 28|not released|not out/gi)).toEqual(['Not out', 'Sep 28']);
  await expect(page.getByTestId('prepare-ledger')).toHaveCount(0);
});

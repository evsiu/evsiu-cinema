// Caught up on a show whose next episode is not out yet: the banner's button says the day and opens the show page (Edison, 30 Dec 2026)
import { expect, test, type Page, type Route } from '@playwright/test';

// one sign-in for the whole file: the server takes 10 a minute from one address, and the tests beside this one sign in too
test.describe.configure({ mode: 'serial' });
let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await signIn();
});
test.afterEach(() => page.unrouteAll({ behavior: 'ignoreErrors' }));
test.afterAll(() => page?.close());
const unreleased = { label: 'Not released yet — Sep 28, 2031', until: '2031-09-28' };
const SHOW = 'tmdb-tv-900101';

async function signIn() {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  const pin = page.getByTestId('pin-password');
  await pin.waitFor({ timeout: 4000 }).then(async () => { await pin.fill('1234'); await page.keyboard.press('Enter'); }, () => undefined);
  await expect(page.getByTestId('home')).toBeVisible();
}

/** the server's answer; its limit on requests per address says when to ask again */
async function answer(r: Route) {
  let res = await r.fetch();
  for (let n = 0; res.status() === 429 && n < 3; n++) {
    await new Promise((ok) => setTimeout(ok, Number(res.headers()['retry-after'] ?? 1) * 1000));
    res = await r.fetch();
  }
  return res;
}

async function open(url: string) {
  // the banner holds this one show, and its page has the same next episode
  await page.route(/\/api\/home(\?|$)/, async (r) => {
    const res = await answer(r);
    const j = await res.json();
    await r.fulfill({ response: res, json: { ...j, hero: [{ ...j.hero[0], id: SHOW, tmdbId: 900101, kind: 'show', title: 'Low Tide', logo: undefined, unreleased: undefined, nextOut: { season: 2, number: 3, unreleased } }] } });
  });
  await page.route('**/api/title/show/**', async (r) => {
    const res = await answer(r);
    const j = await res.json();
    if (!j.seasons) return r.fulfill({ response: res });
    const ep = { id: 'tmdbep-900101-2-3', showId: SHOW, season: 2, number: 3, title: 'Part 3', overview: '', runtimeMin: 40, still: { kind: 'proc', seed: 's', label: 's', variant: 'still' }, availability: { state: 'ondemand' }, airDate: '2031-09-28', unreleased };
    await r.fulfill({ response: res, json: { ...j, nextEpisodeId: ep.id, seasons: [...j.seasons.filter((s: { number: number }) => s.number !== 2), { number: 2, name: 'Season 2', availability: { state: 'ondemand' }, episodes: [ep] }] } });
  });
  await page.goto(url);
}

test('a Play link on the show itself (evsiu Home) opens the show page; Back leaves it for Home', async () => {
  await open('/');
  await expect(page.getByTestId('hero-play')).toBeVisible();
  await page.evaluate((id) => { history.pushState({}, '', `/play/${id}`); dispatchEvent(new PopStateEvent('popstate')); }, SHOW);
  await expect(page).toHaveURL(new RegExp(`/title/show/${SHOW}`));
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect(page.getByTestId('prepare')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('home')).toBeVisible();
});

for (const [name, viewport, q] of [['a phone', { width: 360, height: 740 }, ''], ['an iPad', { width: 820, height: 1180 }, ''], ['a desktop', { width: 1920, height: 1080 }, ''], ['a TV', { width: 960, height: 540 }, '?layout=tv']] as const) {
  test(`the banner on ${name}: the day on the button, the show page behind it`, async () => {
    await page.setViewportSize(viewport);
    await open(`/${q}`);
    const play = page.getByTestId('hero-play');
    await expect(play).toHaveText('S2 E3 · Coming Sep 28, 2031');
    // the buttons stay on the screen, on one line
    const boxes = await Promise.all(['hero-play', 'hero-list', 'hero-info'].map(async (id) => (await page.getByTestId(id).boundingBox())!));
    expect(boxes.every((b) => b.x >= 0 && b.x + b.width <= viewport.width)).toBe(true);
    expect(Math.abs(boxes[0].y + boxes[0].height / 2 - boxes[2].y - boxes[2].height / 2)).toBeLessThan(4);
    await page.screenshot({ path: `test-results/next-not-out-${viewport.width}.png` });
    if (q) {
      await expect(play).toHaveAttribute('data-focused', 'true');
      await page.keyboard.press('Enter');
    } else await play.click();
    await expect(page).toHaveURL(new RegExp(`/title/show/${SHOW}`));
    await expect(page.getByTestId('title-play')).toHaveText('S2 E3 · Coming Sep 28, 2031');
  });
}

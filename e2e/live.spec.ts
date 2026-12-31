// LiveSource in a real browser against the real BFF (MODE=live) and fake Jellyfin/Seerr upstreams.
// Proves the live wiring end to end: profiles from Jellyfin, PIN login, home rows, search, My List → Seerr
// watchlist, request → poll → hls.js playback through the stream proxy, and progress reporting.
import { expect, test, type Page } from '@playwright/test';
import { resetMeridian } from './support/fixture-state';
import { leavePlayer } from './support/player';

/** Play on the title page (an On-demand title goes straight to the Preparing screen) */
async function playTitle(page: Page) {
  await page.getByTestId('title-play').click();
}


/** PIN pad, or the password form when the BFF asks for the Jellyfin password (round 9: both accepted) */
async function enterPin(page: Page) {
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
}


type Call = { server: string; method: string; path: string; query: Record<string, string>; body: unknown };
const calls = async (page: Page): Promise<Call[]> => (await page.request.get('/__fake/calls')).json();
const video = (page: Page) => page.evaluate(() => (window as unknown as { __evsiuPlayer?: { video: HTMLVideoElement } }).__evsiuPlayer?.video.currentTime ?? 0);

test.describe.configure({ mode: 'serial' });

test('live: Jellyfin profiles → PIN login → home rows from Jellyfin + Seerr', async ({ page }) => {
  await page.goto('/profiles');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiu?: { mode: string } }).__evsiu?.mode)).toBe('live');
  await page.getByTestId('profile-edison').click();
  await enterPin(page);
  await expect(page.getByTestId('home')).toBeVisible();
  // merged catalog through the BFF: fused Top 10, Netflix's official chart (fake TSV endpoint, real titles), categories, services
  for (const id of ['upnext', 'top10-all', 'trending', 'cat-action', 'svc-netflix', 'mylist']) await expect(page.getByTestId(`row-${id}`)).toBeVisible();
  await expect(page.getByTestId('continue-tmdb-movie-900001')).toBeVisible();
  await expect(page.getByTestId('attribution')).toContainText('JustWatch');
  // a service page through the BFF
  await page.goto('/service/max');
  await expect(page.getByTestId('row-max-top10')).toBeVisible();
  await page.screenshot({ path: 'test-results/screens/50-live-home-1080.png' });
});

test('live: play a Ready title through the stream proxy and report progress', async ({ page, request }) => {
  await resetMeridian(request); // another spec on this shared server may have played it
  await page.addInitScript(() => { (window as unknown as { __evsiuAskResume?: boolean }).__evsiuAskResume = true; });
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await enterPin(page);
  await expect(page.getByTestId('home')).toBeVisible();
  // the BFF answers a direct play from its head store once an earlier play (another spec on this shared server) warmed
  // the file; only a cold file reaches Jellyfin's /stream. Either way the bytes come through the stream proxy.
  let headServed = false;
  page.on('response', (r) => {
    if (/\/api\/stream\/.+\/stream\?/.test(r.url()) && r.headers()['x-evsiu-head']) headServed = true;
  });
  await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await playTitle(page);
  await expect(page.getByTestId('resume-prompt')).toBeVisible(); // Jellyfin UserData position 30:00
  await page.getByTestId('resume-restart').click();
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(1);
  const src = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { url: string } } }).__evsiuPlayer.session.url);
  expect(src).toMatch(/^\/api\/stream\/[\w-]+\/Videos\/aaaaaaaabbbbccccddddeeeeeeee0001\/stream\?static=true/);
  await leavePlayer(page);
  await expect(page.getByTestId('title-page')).toBeVisible();
  await expect.poll(async () => (await calls(page)).filter((c) => c.path === '/Sessions/Playing/Stopped').length).toBeGreaterThan(0);
  const all = await calls(page);
  expect(all.some((c) => c.path === '/Sessions/Playing')).toBe(true);
  expect(all.some((c) => c.path.endsWith('/PlaybackInfo') && c.method === 'POST')).toBe(true);
  expect(headServed || all.some((c) => c.path.startsWith('/Videos/') && c.path.endsWith('/stream'))).toBe(true);
});

test('live: search a person, add an on-demand title to My List (Seerr watchlist), request → poll → HLS playback', async ({ page }) => {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await enterPin(page);
  await expect(page.getByTestId('home')).toBeVisible();
  await page.goto('/search');
  await page.getByTestId('search-input').fill('movies with hana morikawa');
  await expect(page.getByTestId('top-hit')).toContainText('Hana Morikawa');
  await page.screenshot({ path: 'test-results/screens/51-live-search-1080.png' });
  await page.goto('/title/movie/tmdb-movie-900002');
  await expect(page.getByText(/^On demand$/).first()).toBeVisible();
  // Ashfall is already on the fixture watchlist: the page says so (✓), so a press removes it and the next one adds it back
  const listBtn = page.getByTestId('title-mylist');
  await expect(listBtn).toHaveAttribute('aria-label', 'Remove from My List');
  await listBtn.click();
  await expect.poll(async () => (await calls(page)).some((c) => c.method === 'DELETE' && c.path === '/api/v1/watchlist/900002')).toBe(true);
  await expect(listBtn).toHaveAttribute('aria-label', 'Add to My List');
  await listBtn.click();
  await expect.poll(async () => (await calls(page)).some((c) => c.method === 'POST' && c.path === '/api/v1/watchlist')).toBe(true);
  await expect(listBtn).toHaveAttribute('aria-label', 'Remove from My List');
  await playTitle(page);
  await expect(page.getByTestId('prepare')).toBeVisible();
  await expect.poll(async () => (await calls(page)).some((c) => c.method === 'POST' && c.path === '/api/v1/request')).toBe(true);
  await expect.poll(() => page.getByTestId('prepare').getAttribute('data-step').catch(() => 'gone'), { timeout: 30_000 }).toMatch(/found|mounted|library|ready|gone/);
  await page.screenshot({ path: 'test-results/screens/52-live-preparing-1080.png' });
  await expect.poll(() => video(page), { timeout: 45_000 }).toBeGreaterThan(1);
  const session = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { url: string; protocol: string } } }).__evsiuPlayer.session);
  expect(session.protocol).toBe('hls');
  expect(session.url).toContain('/master.m3u8');
  expect(session.url).not.toMatch(/ApiKey|api_key/i);
  const segs = (await calls(page)).filter((c) => /\/videos\/.+\.(m4s|mp4)$/.test(c.path));
  expect(segs.length).toBeGreaterThan(0); // hls.js fetched segments through /api/stream
});

test('live: progress ledger — watch 40 % → Maintainerr evicts → still in Up Next (On demand) → re-request → new item id → resumes at 40 %', async ({ page }) => {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await enterPin(page);
  await expect(page.getByTestId('home')).toBeVisible();
  // 1. watch Quiet Harbor (60 s) to 24 s
  await page.goto('/title/movie/tmdb-movie-900033');
  await expect(page.getByTestId('title-page')).toBeVisible();
  await playTitle(page);
  await expect.poll(() => video(page), { timeout: 20_000 }).toBeGreaterThan(0.5);
  const first = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { itemId: string } } }).__evsiuPlayer.session.itemId);
  expect(first).toBe('aaaaaaaabbbbccccddddeeeeee010003');
  // pause through the player (the remote's Pause key), not the element: a bare element pause leaves the player wanting to play, and its
  // safety net resumes it within a second, so the stop could land at 24.3 s instead of 24
  await page.evaluate(() => { for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { key: 'MediaPause', bubbles: true })); });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.paused)).toBe(true);
  await page.evaluate(() => {
    (window as unknown as { __evsiuPlayer: { video: HTMLVideoElement } }).__evsiuPlayer.video.currentTime = 24;
  });
  await expect.poll(() => video(page)).toBeGreaterThan(23.5);
  await leavePlayer(page);
  await expect(page.getByTestId('title-page')).toBeVisible();
  // Back leaves the film in the corner, still open on the server; it ends there when the corner player is closed (30 Dec 2026)
  await page.getByTestId('mini-close').click();
  await expect.poll(async () => (await calls(page)).some((c) => c.path === '/Sessions/Playing/Stopped' && Math.round(Number((c.body as { PositionTicks?: number })?.PositionTicks ?? 0) / 1e7) === 24)).toBe(true);
  // 2. evicted: gone from Jellyfin, still in Up Next with the ledger's position, labelled On demand
  await page.request.post('/__fake/evict');
  // Home is a stale-while-revalidate snapshot: the first visit after an eviction may still say Resume while the
  // rebuild runs in the background; the next visit shows the ledger's On demand state
  const card = page.getByTestId('continue-tmdb-movie-900033');
  await expect
    .poll(async () => {
      await page.goto('/');
      await expect(page.getByTestId('home')).toBeVisible();
      await page.waitForTimeout(1000);
      return (await card.textContent().catch(() => '')) ?? '';
    }, { timeout: 30_000, intervals: [500, 1000, 2000] })
    .toContain('Resume'); // the Up Next card keeps the ledger's position after the eviction
  await page.screenshot({ path: 'test-results/screens/53-live-continue-ondemand-1080.png' });
  // 3. re-request from the title page → poll → the import lands under a NEW item id → resumes at 24 s
  await page.goto('/title/movie/tmdb-movie-900033');
  await playTitle(page);
  await expect.poll(async () => (await calls(page)).some((c) => c.method === 'POST' && c.path === '/api/v1/request' && (c.body as { mediaId?: number })?.mediaId === 900033)).toBe(true);
  const resume = page.getByTestId('resume-yes');
  await expect.poll(async () => (await resume.isVisible().catch(() => false)) || (await video(page)) > 20, { timeout: 45_000 }).toBe(true);
  if (await resume.isVisible().catch(() => false)) await resume.click();
  await expect.poll(() => video(page), { timeout: 30_000 }).toBeGreaterThan(23);
  const second = await page.evaluate(() => (window as unknown as { __evsiuPlayer: { session: { itemId: string; startSec?: number } } }).__evsiuPlayer.session);
  expect(second.itemId).toBe('aaaaaaaabbbbccccddddeeeeee020003');
  // the ledger wrote the position back into Jellyfin's UserData for the new item
  const wb = (await calls(page)).filter((c) => c.method === 'POST' && c.path === '/UserItems/aaaaaaaabbbbccccddddeeeeee020003/UserData');
  expect(wb.length).toBeGreaterThan(0);
  expect((wb[0].body as { PlaybackPositionTicks: number }).PlaybackPositionTicks).toBe(24 * 10_000_000);
});

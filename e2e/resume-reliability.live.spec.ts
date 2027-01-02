// Resume reliability against the real BFF build + fake Jellyfin (LiveSource: keepalive reports, the device queue, clock stamps).
// Reports are answered in the page (page.route), recorded, so the shared fake server's progress state is left alone (see c8-player.live.spec.ts).
import { expect, test, type Page } from '@playwright/test';
import { leavePlayer } from './support/player';

type W = { __evsiuPlayer?: { video: HTMLVideoElement; session: { startSec: number } } };
type Body = { event: string; positionSec: number; at: number; sentAt: number; itemId: string; queued?: boolean };
const T = (page: Page) => page.evaluate(() => (window as unknown as W).__evsiuPlayer?.video.currentTime ?? 0);

/** open the 60 s test film from its title page (inside the SPA), and seek to 10 s: whatever resume point the fake has is out of the way */
async function playHarbor(page: Page) {
  await page.goto('/title/movie/tmdb-movie-900033');
  await page.getByTestId('title-play').click();
  await expect.poll(() => T(page), { timeout: 30_000 }).toBeGreaterThan(0.5).catch(async (e) => {
    // say what the page showed instead (a late-shard failure here gave no clue)
    const state = await page.evaluate(() => {
      const v = (window as unknown as W).__evsiuPlayer?.video;
      return {
        url: location.pathname, player: !!v, videos: document.querySelectorAll('video').length,
        video: v && { src: (v.currentSrc || v.src).slice(0, 120), paused: v.paused, ready: v.readyState, net: v.networkState, err: v.error && `${v.error.code} ${v.error.message}` },
        text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300),
      };
    });
    throw new Error(`${(e as Error).message.split('\n')[0]} — ${JSON.stringify(state)}`);
  });
  await page.evaluate(() => { (window as unknown as W).__evsiuPlayer!.video.currentTime = 10; });
  await expect.poll(() => T(page), { timeout: 20_000 }).toBeGreaterThan(11);
}
const click = (page: Page, id: string) => page.evaluate((i) => (document.querySelector(`[data-testid=${i}]`) as HTMLElement).click(), id);

async function signIn(page: Page, bodies: Body[]) {
  await page.route('**/api/playback/report', async (r) => {
    bodies.push(r.request().postDataJSON() as Body);
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
const last = (bs: Body[], ev: string) => [...bs].reverse().find((b) => b.event === ev && b.positionSec > 1);

test('Back from the player saves the exact playhead, stamped with this device clock and send time; closing the corner player sends the stop', async ({ page }) => {
  const bodies: Body[] = [];
  await signIn(page, bodies);
  await playHarbor(page);
  bodies.length = 0;
  const t = await T(page);
  await leavePlayer(page);
  await expect(page).not.toHaveURL(/\/play\//);
  await expect.poll(() => last(bodies, 'progress')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(t - 1);
  const stamped = (b: Body, at: number) => {
    expect(Math.abs(b.positionSec - at)).toBeLessThan(1.2);
    expect(Math.abs(b.at - Date.now())).toBeLessThan(10_000);
    expect(Math.abs(b.sentAt - Date.now())).toBeLessThan(10_000);
  };
  stamped(last(bodies, 'progress')!, t);
  // the film goes on in the corner: a stop now would end its converter on the server (30 Dec 2026)
  expect(bodies.filter((b) => b.event === 'stop')).toEqual([]);
  // the address changes a moment before the corner player is drawn (1 Jan 2027: a slow runner clicked too early)
  await expect(page.getByTestId('mini-close')).toBeAttached();
  const closedAt = await T(page);
  await click(page, 'mini-close');
  await expect.poll(() => last(bodies, 'stop')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(closedAt - 1);
  stamped(last(bodies, 'stop')!, closedAt);
});

test('the app hidden while playing sends a keepalive progress right away; a pause is sent with the position it paused at', async ({ page }) => {
  const bodies: Body[] = [];
  await signIn(page, bodies);
  await playHarbor(page);
  await click(page, 'vp-playpause');
  await expect.poll(() => last(bodies, 'pause')?.positionSec ?? 0, { timeout: 5000 }).toBeGreaterThan(2);
  const paused = await T(page);
  expect(Math.abs(last(bodies, 'pause')!.positionSec - paused)).toBeLessThan(1.5);
  await click(page, 'vp-playpause');
  await expect.poll(() => T(page), { timeout: 10_000 }).toBeGreaterThan(paused + 1);
  bodies.length = 0;
  const t = await T(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => last(bodies, 'progress')?.positionSec ?? 0, { timeout: 3000 }).toBeGreaterThan(t - 1);
});

test('a report that could not be delivered stays in the device queue with its own time and goes out when the network is back', async ({ page, context }) => {
  const bodies: Body[] = [];
  await signIn(page, bodies);
  await playHarbor(page);
  // the network drops: reports fail
  await page.unroute('**/api/playback/report');
  await page.route('**/api/playback/report', (r) => r.abort('internetdisconnected'));
  const t = await T(page);
  await leavePlayer(page);
  await expect(page).not.toHaveURL(/\/play\//);
  const queued = await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('evsiu-pos-queue') ?? '{}') as Record<string, { positionSec: number; at: number; event: string }>)[0]?.positionSec ?? 0), { timeout: 5000 }).toBeGreaterThan(t - 1.2);
  void queued; void context;
  // back online: the next start (or launch) delivers it with `queued` and its original time
  await page.unroute('**/api/playback/report');
  await page.route('**/api/playback/report', async (r) => {
    bodies.push(r.request().postDataJSON() as Body);
    await r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  bodies.length = 0;
  await page.goto('/title/movie/tmdb-movie-900033');
  await page.getByTestId('title-play').click();
  await expect.poll(() => bodies.find((b) => b.queued)?.positionSec ?? 0, { timeout: 15_000 }).toBeGreaterThan(t - 1.2);
  const q = bodies.find((b) => b.queued)!;
  expect(Date.now() - q.at).toBeGreaterThan(0);
  expect(Math.abs(q.sentAt - Date.now())).toBeLessThan(15_000);
});

// Getting a film on a slow or dropping line (27 Dec 2026, an iPhone away from the home network: the server had the film after 13 s, the phone
// was still loading 12 MB of trailer and then waited for an answer that never came). A small proxy in front of the real server code is the line.
import { createServer, request, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 4321);
const ID = 'tmdb-movie-900001';
const REEL = readFileSync(new URL('../web/src/assets/media/reel.webm', import.meta.url));

let proxy: Server;
let url = '';
/** trailer requests still being answered: this line never gets to the end of one */
let clips = 0;
let clipsAsked = 0;
/** pictures this line never gets to the end of (while `heldArt` is on), by address */
let heldArt = false;
const art = new Map<string, number>();
const artHeld = new Set<ServerResponse>();
/** status answers that get lost on the way */
let lose = 0;
let asks: number[] = [];

test.beforeAll(async () => {
  proxy = createServer((req, res) => {
    const path = req.url ?? '/';
    if (path.startsWith('/slow-clip')) {
      clips++;
      clipsAsked++;
      res.writeHead(200, { 'content-type': 'video/webm' });
      res.write(REEL.subarray(0, 60_000));
      const drip = setInterval(() => res.write(Buffer.alloc(2000)), 100);
      res.on('close', () => (clearInterval(drip), clips--));
      return;
    }
    // the title page opens: what Home had asked for just before it was left is not this page's (30 Dec 2026: on a busy machine a few of its
    // row pictures were still held here, and were counted as the title page's)
    if (path.startsWith('/title/')) for (const r of artHeld) r.destroy();
    if (heldArt && path.startsWith('/api/img?')) {
      art.set(path, (art.get(path) ?? 0) + 1);
      artHeld.add(res);
      res.on('close', () => artHeld.delete(res));
      res.on('close', () => (art.get(path)! > 1 ? art.set(path, art.get(path)! - 1) : art.delete(path)));
      return;
    }
    if (path.startsWith('/api/status/')) {
      asks.push(Date.now());
      if (asks.length <= lose) return;
    }
    const up = request({ host: '127.0.0.1', port: LIVE_PORT, path, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
test.beforeEach(() => {
  clips = clipsAsked = lose = 0;
  heldArt = false;
  art.clear();
  asks = [];
});
test.afterAll(() => {
  proxy.closeAllConnections();
  proxy.close();
});

async function openTitle(page: Page, holdArt = false) {
  await page.goto(`${url}/profiles`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home').or(page.getByTestId('pin-password'))).toBeVisible();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
  await page.route(new RegExp(`/api/title/movie/${ID}(\\?|$)`), async (r) => {
    const res = await r.fetch();
    return r.fulfill({ response: res, json: { ...(await res.json()), availability: { state: 'ondemand' }, lanes: undefined } });
  });
  await page.route('**/api/preview/**', (r) => r.fulfill({ json: { ready: true, kind: 'youtube', state: 'ready', url: '/slow-clip', startSec: 0, height: 1080, clipSec: 60 } }));
  await page.route('**/api/request', (r) => r.fulfill({ json: { titleId: ID, availability: { state: 'requested' }, event: { step: 'requested', progress: 0.05, message: 'Requested' } } }));
  if (holdArt) {
    // only once Home is gone: a browser opens six connections to one address, and Home's own held pictures left none for the title page
    await page.goto('about:blank');
    heldArt = true;
  }
  // (not until "load": a picture this line never finishes can hold that back for ever)
  await page.goto(`${url}/title/movie/${ID}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('title-play')).toBeVisible();
}
const answer = (page: Page, step: string) => page.route(`**/api/status/${ID}*`, (r) => r.fulfill({ json: { titleId: ID, availability: { state: 'preparing' }, event: { step, progress: 0.2, message: 'Searching' } } }));

test('Play pressed while the trailer is still loading: the line is free for the film', async ({ page }) => {
  await openTitle(page);
  await answer(page, 'searching');
  await expect.poll(() => clips, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  await expect.poll(() => clips, { timeout: 4000 }).toBe(0);
});

test('Play pressed while pictures are still loading: only the backdrop on screen goes on, in one size', async ({ page }) => {
  await openTitle(page, true);
  await answer(page, 'searching');
  await expect.poll(() => art.size).toBeGreaterThan(2);
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  const big = () => [...art.keys()].filter((u) => Number(/[&?]w=(\d+)/.exec(u)?.[1] ?? 0) > 100);
  await expect.poll(() => big().length, { timeout: 3500 }).toBeLessThanOrEqual(1);
  expect(big().every((u) => u.includes('bd900001'))).toBe(true);
});

test('a trailer that gave up stops loading, though the page stays', async ({ page }) => {
  await openTitle(page);
  await expect.poll(() => clips, { timeout: 15_000 }).toBeGreaterThan(0);
  // both tries give up in turn (the clip never gets further): then nothing may be left loading
  await expect(page.getByTestId('title-preview')).toHaveCount(0, { timeout: 40_000 });
  await expect.poll(() => clips, { timeout: 4000 }).toBe(0);
  await expect(page.getByTestId('title-play')).toBeVisible();
  expect(clipsAsked).toBeGreaterThan(0);
});

test('an answer that gets lost on the way is asked for again', async ({ page }) => {
  lose = 1;
  await openTitle(page);
  asks = [];
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  await expect.poll(() => asks.length, { timeout: 20_000 }).toBeGreaterThan(1);
  expect(asks[1]! - asks[0]!).toBeLessThan(12_000);
});

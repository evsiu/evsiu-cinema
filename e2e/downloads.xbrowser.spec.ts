// Getting, saving and deleting titles answers at once, on every browser family (playwright.xbrowser.config.ts): a film saved on this device is about
// 2,000 pieces, and a title that has just become ready starts loading while the Preparing screen still draws its tick. The limits are what a person
// notices, with room for a slow test machine (before 24 Dec 2026: the row waited for every piece, the play for 1.5 s to 4 s more).
import { expect, test, type Page } from '@playwright/test';

const LIVE = `http://127.0.0.1:${process.env.E2E_LIVE_PORT ?? 4321}`;
const DAY = 86_400_000;

async function signIn(page: Page) {
  await page.goto(`${LIVE}/profiles`);
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test('deleting a saved film: the row goes at once, its 2,000 pieces after it, the other copy stays', async ({ page }) => {
  const now = Date.now();
  const rec = (id: string, title: string) => ({ id, profile: '', titleId: `tmdb-movie-${id}`, kind: 'movie', title, deviceId: 'web-e2e', deviceName: 'E2E', quality: 'standard', issuedAt: now, expiresAt: now + 14 * DAY, state: 'ready', remainingMs: 14 * DAY });
  const recs = [rec('big', 'Two Thousand Pieces'), rec('keep', 'Stays Here')];
  const ended = new Set<string>();
  await page.route(/\/api\/downloads(\/|\?|$)/, (r) => {
    const id = new URL(r.request().url()).pathname.split('/')[3];
    if (r.request().method() === 'DELETE') return ended.add(id!), r.fulfill({ status: 204, body: '' });
    return r.fulfill({ json: { downloads: recs.filter((x) => !ended.has(x.id)), policy: {} } });
  });
  await signIn(page);
  await page.evaluate(async (list) => {
    localStorage.setItem('evsiu.deviceId', 'web-e2e');
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('evsiu-downloads', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('d', { keyPath: 'rec.id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise<void>((res, rej) => {
      const t = db.transaction('d', 'readwrite');
      for (const rec of list) t.objectStore('d').put({ rec, status: 'done', progress: 1, bytesDone: 3e9, entry: 'master.m3u8', subs: [], audio: [], durationSec: 6000, chapters: [], positionSec: 0 });
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
    db.close();
  }, recs);
  // storage as slow as a phone's: the row must not wait for it
  await page.addInitScript(() => {
    const del = Cache.prototype.delete;
    Cache.prototype.delete = async function (this: Cache, ...a: Parameters<Cache['delete']>) {
      await new Promise((r) => setTimeout(r, 4));
      return del.apply(this, a);
    };
  });
  await page.goto(`${LIVE}/downloads`);
  await expect(page.getByTestId('download-big')).toBeVisible();
  // the pieces go in on this page: the throwaway WebKit of a test run came up empty when they were stored one page earlier
  await page.evaluate(async () => {
    const c = await caches.open('evsiu-dl-v1');
    const fill = async (id: string, n: number) => {
      for (let i = 0; i < n; i += 50) await Promise.all(Array.from({ length: Math.min(50, n - i) }, (_, k) => c.put(`/_dl/${id}/r${i + k}.ts`, new Response('x'))));
    };
    await fill('big', 2000);
    await fill('keep', 20);
  });
  const pieces = () => page.evaluate(async () => (await (await caches.open('evsiu-dl-v1')).keys()).map((k) => k.url.split('/_dl/')[1]!.split('/')[0]).reduce<Record<string, number>>((n, k) => ((n[k!] = (n[k!] ?? 0) + 1), n), {}));
  expect(await pieces()).toEqual({ big: 2000, keep: 20 });
  await page.getByTestId('download-delete-big').click();
  await expect(page.getByTestId('download-delete-confirm')).toBeVisible();
  // timed inside the page, from the press to the row being gone
  const ms = await page.evaluate(() => new Promise<number>((res) => {
    const t = performance.now();
    const o = new MutationObserver(() => {
      if (document.querySelector('[data-testid="download-big"]')) return;
      o.disconnect();
      res(Math.round(performance.now() - t));
    });
    o.observe(document.body, { childList: true, subtree: true });
    document.querySelector<HTMLElement>('[data-testid="download-delete-confirm"]')!.click();
  }));
  test.info().annotations.push({ type: 'delete', description: `${ms} ms` });
  console.log(`delete: the row was gone after ${ms} ms`);
  expect(ms).toBeLessThan(700);
  await expect(page.getByTestId('download-delete-confirm')).toHaveCount(0);
  await expect(page.getByTestId('download-keep')).toBeVisible();
  await expect.poll(pieces, { timeout: 30_000 }).toEqual({ keep: 20 });
  expect([...ended]).toEqual(['big']);
});

test('a title that becomes ready: seen at once, and the play is asked for while the tick is still drawn', async ({ page }) => {
  const id = 'tmdb-movie-900001';
  await signIn(page);
  await page.route(new RegExp(`/api/title/movie/${id}(\\?|$)`), async (r) => {
    const res = await r.fetch();
    return r.fulfill({ response: res, json: { ...(await res.json()), availability: { state: 'ondemand' }, lanes: undefined } });
  });
  await page.route('**/api/request', (r) => r.fulfill({ json: { titleId: id, availability: { state: 'requested' }, event: { step: 'requested', progress: 0.05, message: 'Requested' } } }));
  // the server's own behaviour: a change is answered at once, otherwise the answer is held until there is one (up to 3 s)
  let from = 0;
  let readyAt = 0;
  const now = () => {
    const t = Date.now() - from;
    return t < 1500 ? { step: 'searching', progress: 0.2, message: 'Searching' } : t < 2300 ? { step: 'library', progress: 0.9, message: 'Adding' } : { step: 'ready', progress: 1, message: 'Ready' };
  };
  await page.route(`**/api/status/${id}*`, async (r) => {
    from ||= Date.now();
    readyAt = from + 2300;
    const seen = (new URL(r.request().url()).searchParams.get('sig') ?? '').split('|')[0];
    for (const end = Date.now() + 3000; now().step === seen && Date.now() < end; ) await new Promise((s) => setTimeout(s, 20));
    const event = now();
    await r.fulfill({ json: { titleId: id, availability: { state: event.step === 'ready' ? 'ready' : 'preparing' }, event } }).catch(() => undefined);
  });
  let askedAt = 0;
  let asks = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === `/api/play/${id}`) asks++, (askedAt ||= Date.now());
  });
  await page.goto(`${LIVE}/title/movie/${id}`);
  await page.getByTestId('title-play').click();
  await expect(page.getByTestId('prepare')).toBeVisible();
  await expect.poll(() => askedAt, { timeout: 20_000, intervals: [50] }).toBeGreaterThan(0);
  await expect(page.getByTestId('prepare')).toHaveCount(0, { timeout: 20_000 });
  const gone = Date.now();
  console.log(`ready: play asked for after ${askedAt - readyAt} ms, the Preparing screen left after ${gone - readyAt} ms`);
  // (Samsung's old browser draws 5 frames a second on the test machine, which has no graphics chip: asked after 1.2 to 1.5 s and gone after
  // 3.3 to 4.4 s there; before, both came after the whole tick, 6.4 s)
  const slow = test.info().project.name === 'samsung';
  expect(askedAt - readyAt).toBeLessThan(slow ? 2500 : 1500);
  expect(gone - readyAt).toBeLessThan(slow ? 5500 : 4500);
  expect(asks, 'one play, not two').toBe(1);
  // the player's own title read may still be under way when the test is over: that is not a failure
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

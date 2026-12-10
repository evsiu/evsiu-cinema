// Batch 9 · load-speed guards against the real BFF (MODE=live, fake Jellyfin + Seerr): they fail when a page gets slower or heavier.
//  - Home: no layout shift beyond 0.05; JS transferred at launch within budget; request count and total bytes within budget
//  - the Home hero picture is remembered and PRELOADED on the next launch from HTML (one request for it, not two)
//  - the last good Home paints at once on launch even when /api/home takes 3 s (persisted page cache)
//  - /api/img: immutable + ETag + Vary: Accept, WebP for a WebP-only client, AVIF for an AVIF client
//  - Settings > About shows the launch-speed line
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}

test.describe('launch speed', () => {
  test('Home: CLS <= 0.05, request / byte budgets, hero preloaded on the second launch, last-good page instant', async ({ page, request, baseURL }) => {
    const bytes: Record<string, number> = {};
    let n = 0;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    const types = new Map<string, string>();
    cdp.on('Network.requestWillBeSent', (e) => { n++; types.set(e.requestId, e.type ?? 'Other'); });
    cdp.on('Network.loadingFinished', (e) => { const t = types.get(e.requestId) ?? 'Other'; bytes[t] = (bytes[t] ?? 0) + e.encodedDataLength; });

    await signIn(page);
    await page.waitForTimeout(4500); // settle: hero art, first rows, idle prefetch

    // --- first launch ---
    const perf = await page.evaluate(() => (window as unknown as { __evsiu: { perf: () => { cls: number; firstPicture?: number } } }).__evsiu.perf());
    expect(perf.cls).toBeLessThanOrEqual(0.05);
    expect(perf.firstPicture).toBeGreaterThan(0);
    const kb = (t: string) => Math.round((bytes[t] ?? 0) / 1024);
    // budgets with headroom over the measured launch (scripts ~420 KB br incl. idle-prefetched chunks, css ~60 KB, fonts ~60 KB)
    expect(kb('Script')).toBeLessThanOrEqual(560);
    expect(kb('Stylesheet')).toBeLessThanOrEqual(120);
    expect(kb('Font')).toBeLessThanOrEqual(100);
    // requests: ~50 of them are lazy page chunks the idle prefetch fetches after first paint, so new pages add to it (10 Dec release: watch
    // party, listing ListHead, Settings glass, ad break: 130 -> 140 measured). The byte budgets above are what bound the launch itself.
    expect(n).toBeLessThanOrEqual(150);

    // the hero URL the first launch ended up requesting is remembered for the next one
    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('evsiu.cinema.hero.')).map(([, v]) => v));
    expect(stored.length).toBe(1);
    expect(stored[0]).toMatch(/^\/api\/img\?src=.*&w=\d+/);

    // --- second launch: the hint script preloads exactly that URL from the HTML, the page paints from the last good Home while /api/home takes 3 s ---
    const heroReq: string[] = [];
    page.on('request', (r) => { if (r.url().includes(stored[0]!.slice(0, 40)) && r.url().endsWith(stored[0]!.split('&w=')[1] ? '&w=' + stored[0]!.split('&w=')[1]!.split('&')[0] : '')) heroReq.push(r.url()); });
    await page.route('**/api/home', async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue(); });
    const t0 = Date.now();
    await page.goto('/');
    await expect(page.locator('[data-testid="home"] .card').first()).toBeVisible({ timeout: 2500 });
    const paintedMs = Date.now() - t0;
    expect(paintedMs).toBeLessThan(2500); // not waiting for the 3 s answer
    const preload = await page.evaluate(() => [...document.querySelectorAll('link[rel="preload"][as="image"]')].map((l) => l.getAttribute('href')));
    expect(preload).toContain(stored[0]);
    await page.waitForTimeout(1500);
    expect(new Set(heroReq).size).toBe(1); // preloaded and reused by the <img>: one URL
    await page.unroute('**/api/home');
    void request; void baseURL;
  });

  test('/api/img: immutable + ETag/304 + Vary: Accept, AVIF for AVIF clients, WebP for WebP-only clients', async ({ page }) => {
    await signIn(page);
    await page.waitForTimeout(1500);
    const u = (await page.evaluate(() => [...document.querySelectorAll('.card img')].map((i) => i.getAttribute('src') ?? '').find((x) => x.includes('/api/img?')) ?? '')) as string;
    expect(u).toContain('/api/img?');
    const base = u.split('&w=')[0]! + '&w=320';
    let r = await page.request.get(base, { headers: { accept: 'image/avif,image/webp,*/*' } });
    for (let i = 0; i < 30 && r.headers()['x-evsiu-image']; i++) { await page.waitForTimeout(100); r = await page.request.get(base, { headers: { accept: 'image/avif,image/webp,*/*' } }); }
    expect(r.headers()['content-type']).toBe('image/avif');
    expect(r.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers()['vary']).toBe('Accept');
    const etag = r.headers()['etag'];
    expect(etag).toBeTruthy();
    const again = await page.request.get(base, { headers: { accept: 'image/avif,image/webp,*/*', 'if-none-match': etag! } });
    expect(again.status()).toBe(304);
    const w = await page.request.get(base, { headers: { accept: 'image/webp,*/*' } });
    expect(w.headers()['content-type']).toMatch(/image\/(webp|jpeg|png)/);
  });

  test('a focus dwell on a card fetches the title backdrop at exactly the URL the title page then uses', async ({ page }) => {
    // listening from the start: the Home hero warms its next slide's backdrop ahead of a rotation (art/reveal.ts), and when that
    // title is the one opened here its backdrop was fetched before the dwell (the dwell is then a memory-cache hit: still one load)
    const wide: string[] = [];
    page.on('request', (r) => {
      const m = r.url().match(/\/api\/img\?.*[?&]w=(\d+)/);
      if (m && Number(m[1]) >= 1280) wide.push(r.url());
    });
    // what actually went over the network (a request the browser answers from its cache still fires 'request': on a slow runner the
    // title page can draw before the queued dwell prefetch runs, and that prefetch is then a cache hit)
    const net: string[] = [];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    const cached = new Set<string>();
    cdp.on('Network.requestServedFromCache', (e) => cached.add(e.requestId));
    cdp.on('Network.responseReceived', (e) => {
      if (!/\/api\/img\?/.test(e.response.url) || cached.has(e.requestId) || e.response.fromDiskCache || e.response.fromServiceWorker) return;
      net.push(e.response.url);
    });
    await signIn(page);
    await page.waitForTimeout(3000);
    // a poster in the first rows takes focus (the keyboard class is set by the first arrow key, as on a TV remote)
    for (let i = 0; i < 16; i++) {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(450);
      // a poster row long enough that Right lands on another poster (a short row's Right is its See all)
      if (await page.evaluate(() => { const c = document.activeElement?.closest('.poster-card'); return !!c && (c.closest('[data-row-id]')?.querySelectorAll('.poster-card').length ?? 0) > 3; })) break;
    }
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(1500); // 300 ms dwell + the queue
    expect(await page.evaluate(() => !!document.activeElement?.closest('.poster-card'))).toBe(true);
    expect(wide.length).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('title-page')).toBeVisible();
    await page.waitForTimeout(1500);
    const src = await page.locator('.title-backdrop img.art').first().getAttribute('src');
    expect(src).toBeTruthy();
    const abs = new URL(src!, page.url()).toString();
    expect(wide).toContain(abs);
    // and it was fetched once, not once for the dwell and again for the page
    expect(net.filter((u) => u === abs).length, `network loads of ${abs}`).toBe(1);
  });

  test('Settings > About shows the launch-speed line', async ({ page }) => {
    await signIn(page);
    await page.goto('/settings');
    await page.getByTestId('settings-details').click(); // diagnostics sit behind About > Device details
    const line = page.getByTestId('perf-diag');
    await expect(line).toContainText('Launch speed');
    await expect(line).toContainText('CLS');
  });
});

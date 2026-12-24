// Reload that works on every engine. Playwright's Safari engine (WebKit build 2215) crashes on the second reload of an address that was put
// there with history.pushState, and on any page load after a Back between two such addresses. A blank page with one line of script does it
// too (24 Dec 2026), so it is not the app. Its Firefox sometimes loses touch with a page reloaded in place under a service worker: the page
// is there and goes on working (a picture shows it, its requests go out) but no question to it is ever answered. Going by an empty page
// first loads the same address just as fresh, without either.
import type { Page } from '@playwright/test';

const chromium = (page: Page): boolean => page.context().browser()?.browserType().name() === 'chromium';

export async function reload(page: Page): Promise<void> {
  if (chromium(page)) return void (await page.reload());
  await loadFresh(page, page.url());
}

/** page.goto for the first page of a test (every sign-in), or after a Back inside the app. Two faults of Playwright's own engines (24 Dec 2026):
 *  - Firefox: 1 opening in 10 or so of the app as a new tab's very first page never reported "loaded" (all 20 times the page itself said it had loaded in under 0.5 s and was drawing at full speed); with an
 *    empty page first, 0 of 145
 *  - WebKit: about 1 load in several hundred answers "WebKit encountered an internal error". That one error is asked again once; every other
 *    error fails the test */
export async function loadFresh(page: Page, url: string): Promise<void> {
  if (chromium(page)) return void (await page.goto(url));
  const load = async () => {
    await page.goto('about:blank');
    await page.goto(url);
  };
  await load().catch((e: Error) => {
    if (!/WebKit encountered an internal error/.test(e.message)) throw e;
    return load();
  });
}

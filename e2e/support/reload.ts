// Reload that works on every engine. Playwright's Safari engine (WebKit build 2215) crashes on the second reload of an address that was put
// there with history.pushState, and on any page load after a Back between two such addresses. A blank page with one line of script does it
// too (24 Dec 2026), so it is not the app. Going by an empty page first loads the same address just as fresh, without the crash.
import type { Page } from '@playwright/test';

export async function reload(page: Page): Promise<void> {
  if (page.context().browser()?.browserType().name() !== 'webkit') return void (await page.reload());
  await loadFresh(page, page.url());
}

/** page.goto after a Back inside the app */
export async function loadFresh(page: Page, url: string): Promise<void> {
  if (page.context().browser()?.browserType().name() === 'webkit') await page.goto('about:blank');
  await page.goto(url);
}

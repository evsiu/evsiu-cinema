// Two faults of Playwright's own Firefox and WebKit builds on page loads, dealt with in one place for every test that runs on them (every
// config that uses these engines imports this file). Measured on 24 Dec 2026:
//  - Firefox: now and then Playwright loses touch with a page as it loads. The page itself is fine (20 of 20 such pages said they had loaded in
//    under half a second and were drawing at full speed), but no question to it is ever answered, nor is the load ever reported.
//  - WebKit: about 1 load in several hundred answers "WebKit encountered an internal error". The process that went away also keeps the
//    storage, and what a page wrote just before can go with it: the load that was asked again came up signed out ("Who's watching?"), and
//    the test waited for a title page until its time ran out. What the page had stored is put back.
// Only these are asked again, once, and each is printed. A page of the app that really hangs still answers questions, so it still fails.
import { createRequire } from 'node:module';
import type { Browser, BrowserContext, BrowserType, Page } from '@playwright/test';

const { firefox, webkit } = createRequire(import.meta.url)('playwright-core') as { firefox: BrowserType; webkit: BrowserType };
/** a load that takes this long is looked at (the slowest honest one on CI is a few seconds) */
const LOOK_MS = 15_000;
const wait = (ms: number) => new Promise<'late'>((r) => setTimeout(() => r('late'), ms));

type Stored = { origin: string; items: [string, string][] };
/** what the page has in localStorage now (null: nothing, or a page without storage) */
const stored = async (page: Page): Promise<Stored | null> => {
  const got = await Promise.race([page.evaluate((): Stored => ({ origin: location.origin, items: Object.entries(localStorage) as [string, string][] })).catch(() => null), wait(1000)]);
  return got && got !== 'late' && got.items.length ? got : null;
};
/** put back what is gone from the same site's storage; false when nothing was */
const putBack = (page: Page, had: Stored): Promise<boolean> =>
  page.evaluate((h) => {
    if (location.origin !== h.origin || h.items.every(([k]) => localStorage.getItem(k) !== null)) return false;
    for (const [k, v] of h.items) localStorage.setItem(k, v);
    return true;
  }, had);

function guardPage(page: Page, engine: 'firefox' | 'webkit'): void {
  const goto = page.goto.bind(page);
  // the site's storage as last seen: a test that leaves for about:blank first has none to read when the fault comes
  let had: Stored | null = null;
  page.goto = async (url, options) => {
    if (engine === 'webkit') {
      had = (await stored(page)) ?? had;
      return goto(url, options).catch(async (e: Error) => {
        if (!/WebKit encountered an internal error/.test(e.message)) throw e;
        console.log(`[engine] WebKit's own internal error on ${url}: asked again`);
        const again = await goto(url, options);
        if (!had || !(await putBack(page, had))) return again;
        console.log(`[engine] WebKit lost what the page had stored with it: put back, asked once more`);
        return goto(url, options);
      });
    }
    const first = goto(url, options);
    first.catch(() => undefined);
    if ((await Promise.race([first.then(() => 'done', () => 'done'), wait(LOOK_MS)])) === 'done') return first;
    // what the page itself says: still loading at this address = a real hang, the test goes on waiting for it (and fails)
    const says = await Promise.race([page.evaluate(() => `${document.readyState} ${location.href}`).catch((e: Error) => `error ${e.message.split('\n')[0]}`), wait(3000)]);
    if (/^(loading|interactive) (?!about:)/.test(says)) return first;
    console.log(`[engine] Playwright lost touch with Firefox on ${url} (the page says: ${says}): asked again`);
    // (an address with a # that is asked again only jumps inside the page Playwright has lost, as on a party link: leave that page first)
    if (url.includes('#')) await goto('about:blank');
    return goto(url, options);
  };
}
function guard(type: BrowserType, engine: 'firefox' | 'webkit'): void {
  const t = type as BrowserType & { __guarded?: boolean };
  if (t.__guarded) return;
  t.__guarded = true;
  const launch = type.launch.bind(type);
  type.launch = async (o) => {
    const browser: Browser = await launch(o);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (c) => {
      const context: BrowserContext = await newContext(c);
      context.on('page', (p) => guardPage(p, engine));
      return context;
    };
    return browser;
  };
}
guard(firefox, 'firefox');
guard(webkit, 'webkit');

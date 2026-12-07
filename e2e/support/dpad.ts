import type { Page } from '@playwright/test';

/** the D-pad cursor: the test id of the control the spatial engine has focused */
export const focusedId = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.querySelector('[data-focused="true"]')?.getAttribute('data-testid') ?? null);

/**
 * One remote press, then wait for the D-pad to settle. The key governor (nav/spatial.tsx) makes one move per painted frame and
 * drops queued presses older than 500 ms, so a test that presses faster than a slow CI browser paints loses presses a person never
 * would. Waits until the cursor has moved (or `ms` has passed: an edge, nowhere to go) and one more frame has been painted.
 */
export async function press(page: Page, key: string, ms = 1200): Promise<string | null> {
  const before = await focusedId(page);
  await page.keyboard.press(key);
  const end = Date.now() + ms;
  let now = before;
  while (Date.now() < end) {
    await page.waitForTimeout(25);
    now = await focusedId(page);
    if (now !== before) break;
  }
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  return now;
}

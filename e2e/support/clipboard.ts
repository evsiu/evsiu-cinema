// Only Chromium lets a test grant clipboard access. Elsewhere the page's copies are kept in the page, so the app's own Copy is still what runs.
import type { BrowserContext } from '@playwright/test';

export async function allowClipboard(ctx: BrowserContext): Promise<void> {
  if (ctx.browser()?.browserType().name() === 'chromium') return ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ctx.addInitScript(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void (text = t), readText: async () => text } });
  });
}

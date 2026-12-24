// Firefox has no "mobile" switch in Playwright: a phone there is the size and the touch screen
import type { BrowserContextOptions, PlaywrightTestOptions, PlaywrightWorkerOptions } from '@playwright/test';

export const mobile = (engine: string): Pick<BrowserContextOptions, 'isMobile'> => (engine === 'firefox' ? {} : { isMobile: true });
/** for test.use() */
export const isMobile = async ({ browserName }: PlaywrightTestOptions & PlaywrightWorkerOptions, use: (v: boolean) => Promise<void>): Promise<void> => use(browserName !== 'firefox');

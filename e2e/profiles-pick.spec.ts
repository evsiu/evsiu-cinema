// evsiu Home's Who's watching on the box hands its pick to evsiu Media (evsiu://profiles?pick=…&next=…, core VoiceLink.kt):
// that profile is signed in at once and the app goes on to the title, with no picker shown in between. Only the app's own
// title / player / Home paths are followed.
import { expect, test } from '@playwright/test';

test('a pick from the home screen signs that profile in and opens the title', async ({ page }) => {
  await page.goto('/profiles?pick=u-guest&next=%2Ftitle%2Fmovie%2Fm-meridian');
  await expect(page).toHaveURL(/\/title\/movie\/m-meridian$/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.profile') ?? 'null'))).toBe('u-guest');
});

test('a next that is not one of the app\'s own title / player / Home paths goes Home', async ({ page }) => {
  await page.goto('/profiles?pick=u-guest&next=%2Fsettings');
  await expect(page).toHaveURL(/\/$/);
});

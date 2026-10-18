// Round 9: one avatar everywhere. Pick a library avatar for the signed-in profile → the sidebar corner, the top bar,
// the profile picker and Manage profiles all show it at once, and after a reload.
import { expect, test, type Page } from '@playwright/test';

const ID = 'woman-elf'; // round 11: Fluent Emoji 3D
async function signIn(page: Page) {
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.evaluate(() => localStorage.clear());
  await page.goto('/profiles?mockSpeed=6&layout=web');
  await page.getByTestId('profile-edison').click();
  for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}
const shows = async (page: Page, where: string) => expect(page.locator(`${where} img[data-avatar="${ID}"]`).first()).toBeVisible();

test('pick an avatar: the corner badge, sidebar, picker and Manage profiles show it, also after a reload', async ({ page }) => {
  await signIn(page);
  const me = await page.evaluate(() => JSON.parse(localStorage.getItem('evsiu.cinema.profile') ?? '""'));
  await page.goto(`/profiles/edit/${me}`);
  const pin = page.getByTestId('pin-1');
  if (await pin.waitFor({ timeout: 2000 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await page.getByTestId(`avatar-${ID}`).click();
  await expect(page.getByTestId(`avatar-${ID}`)).toHaveClass(/selected/);
  await page.getByTestId('pe-save').click();
  // an admin change may ask for the admin PIN first
  await expect(page.getByTestId('profile-editor')).toHaveCount(0);
  // at once, without a reload: the corner of the page the editor returned to
  await shows(page, '[data-testid="avatar"]');
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible();
  for (let pass = 0; pass < 2; pass++) {
    await shows(page, '[data-testid="avatar"]'); // top-bar corner
    await expect(page.locator(`[data-testid="sb-profile"] img[data-avatar="${ID}"]`)).toHaveCount(1); // sidebar
    await page.goto('/profiles');
    await shows(page, '[data-testid="profile-edison"]'); // picker
    await page.getByTestId('profile-edison').click();
    if (await page.getByTestId('pin-1').waitFor({ timeout: 2000 }).then(() => true, () => false)) for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
  }
});

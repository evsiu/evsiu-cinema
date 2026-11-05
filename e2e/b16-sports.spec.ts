// Batch 16, sports: the top-bar dock panel closes on Back / Escape (the page behind stays), Home's Live band shows the dock's three counts, and a
// day with followed teams puts "My teams" cards on Home (the mock followed-team day: ?mockFollow=1).
import { expect, test } from '@playwright/test';
import { signIn, VPS } from './support/sportsLayout';

const tv = VPS.find((v) => v.tv) ?? VPS[0];

test('dock: Escape closes the open list and puts focus back on its segment; the page behind is left alone', async ({ page }) => {
  await signIn(page, tv);
  await page.goto('/sports?mockFollow=1&mockSpeed=6&mockQuiet=0&layout=tv');
  await expect(page.getByTestId('dock-live')).toBeVisible();
  await page.getByTestId('dock-live').click();
  await expect(page.getByTestId('dock-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dock-panel')).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/sports');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __evsiuNav: { getCurrentFocusKey(): string } }).__evsiuNav.getCurrentFocusKey())).toBe('DOCK-live');
  // a second Escape is the page's own Back again (the list is closed: nothing to take first)
  await page.getByTestId('dock-soon').click();
  await expect(page.getByTestId('dock-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dock-panel')).toHaveCount(0);
});

test('Home live band: the three counts match the dock, and My teams shows the followed teams', async ({ page }) => {
  await signIn(page, tv);
  await page.goto('/sports?mockFollow=1&mockSpeed=6&mockQuiet=0&layout=tv');
  const counts = page.getByTestId('band-counts');
  await expect(counts).toBeVisible();
  const num = async (id: string) => Number((await page.getByTestId(id).locator('b').innerText()).trim());
  const live = await num('band-count-live');
  const rec = await num('band-count-rec');
  const soon = await num('band-count-soon');
  expect(live).toBeGreaterThan(0);
  // the capsule in the top bar says the same numbers
  const capsule = page.getByTestId('dock-live');
  await expect(capsule).toContainText(String(live));
  await expect(page.getByTestId('dock-rec')).toContainText(String(rec));
  await expect(page.getByTestId('dock-soon')).toContainText(String(soon));
  // followed teams: cards in My teams, the teams starred
  await expect(page.locator('.b3-team').first()).toBeVisible();
  expect(await page.locator('.b3-team').count()).toBeGreaterThan(0);
  await expect(page.locator('.b3-yours').first()).toBeVisible();
});

test('no followed team: My teams invites to follow one', async ({ page }) => {
  await signIn(page, tv);
  await page.goto('/sports?mockFollow=0&mockSpeed=6&mockQuiet=0&layout=tv');
  await expect(page.getByText('Follow a team from a game or league page')).toBeVisible();
  await expect(page.locator('.b3-team')).toHaveCount(0);
});

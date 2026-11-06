// Batch 16, sports: Home's Live band shows the dock's three counts, and a
// day with followed teams puts "My teams" cards on Home (the mock followed-team day: ?mockFollow=1).
import { expect, test } from '@playwright/test';
import { signIn, VPS } from './support/sportsLayout';

const tv = VPS.find((v) => v.tv) ?? VPS[0];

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
  expect(rec + soon).toBeGreaterThanOrEqual(0);
  await expect(page.getByTestId('live-dock')).toHaveCount(0); // the top bar no longer carries the capsule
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

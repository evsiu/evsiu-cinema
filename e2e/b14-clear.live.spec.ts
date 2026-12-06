// Batch 14 (live-fake stack: fake Jellyfin / Seerr / Radarr, never a real NAS): Settings "Clear all downloaded media" counts first and only
// deletes after the confirmation; Settings "Recently played" clears the row. Neither touches what you have watched.
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  }
  await expect(page.getByTestId('home')).toBeVisible();
}
const fakeCalls = async (page: Page) => (await (await page.request.get('/__fake/janitor/calls')).json()) as { calls: { method: string; path: string; query: Record<string, string> }[]; problems: string[] };

test.beforeAll(async ({ request }) => { await request.post('/__fake/janitor/seed'); });
test.afterAll(async ({ request }) => { await request.post('/__fake/janitor/seed'); });

test('Clear all downloaded media: the count comes first, nothing is deleted until the confirmation', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await page.getByTestId('storage-open').click();
  await page.getByTestId('storage-clearall').click();
  await expect(page.getByTestId('clearall-summary')).toContainText(/\d+ films?/);
  await expect(page.getByTestId('clearall-kept')).toContainText('Pictures');
  expect((await fakeCalls(page)).calls.filter((c) => c.method === 'DELETE')).toEqual([]);
  await page.getByTestId('clearall-confirm').click();
  await expect(page.getByText(/Cleared/)).toBeVisible();
  const fake = await fakeCalls(page);
  const dels = fake.calls.filter((c) => c.method === 'DELETE');
  expect(dels.length).toBeGreaterThanOrEqual(1);
  expect(fake.problems).toEqual([]);
});

test('Recently played: Clear asks first, empties the row; what it showed also leaves Up Next (one list for removal); Restore puts it back', async ({ page }) => {
  await signIn(page);
  // what the row shows before the clear (the restore below puts exactly this back, so later specs on this server still see Up Next)
  const shown = await page.locator('[data-row-id="recent"] [data-testid^="card-"]').evaluateAll((es) => es.map((e) => e.getAttribute('data-testid')!.slice('card-'.length)));
  expect(shown.length).toBeGreaterThan(0);
  await page.goto('/settings');
  await page.getByTestId('recent-clear').click();
  const cleared = page.waitForResponse((r) => r.url().includes('/api/recent/clear'));
  await page.getByTestId('recent-clear-confirm').click();
  const res = await cleared;
  const { prevClearedAt } = (await res.json()) as { prevClearedAt?: number };
  // the profile's session header, as the app sends it
  const auth = Object.fromEntries(Object.entries(res.request().headers()).filter(([k]) => /session/i.test(k)));
  await expect(page.getByText(/Recently played cleared/)).toBeVisible();
  await page.goto('/');
  await expect(page.getByTestId('home')).toBeVisible();
  await expect(page.locator('[data-row-id="recent"]')).toHaveCount(0);
  // nothing was deleted: the restore (the same call an Undo makes) brings the titles back
  const r = await page.request.post('/api/recent/restore', { data: { titleIds: shown, clearedAt: prevClearedAt ?? 0 }, headers: auth });
  expect(r.ok()).toBe(true);
  await page.reload();
  await expect(page.locator('[data-row-id="upnext"]')).toBeVisible();
});

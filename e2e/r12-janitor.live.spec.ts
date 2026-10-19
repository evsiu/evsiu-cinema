// Ephemeral library (live-fake): Settings → "Storage on the NAS" lists what is on the NAS, its size, when each title
// leaves and why; "Clean up now" (with confirmation) runs the janitor against the fake Radarr; a title page that is on
// the NAS says "Leaves the NAS …".
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  await page.goto('/profiles');
  await page.getByTestId('profile-edison').click();
  await page.getByTestId('pin-dots').waitFor();
  if (await page.getByTestId('pin-password').count()) {
    await page.getByTestId('pin-password').fill('1234');
    await page.getByTestId('pin-password-go').click();
  } else for (const k of '1234') await page.getByTestId(`pin-${k}`).click();
  await expect(page.getByTestId('home')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  await request.post('/__fake/janitor/seed');
});
test.afterAll(async ({ request }) => {
  await request.post('/__fake/janitor/seed');
});

test('Storage on the NAS: what is there, how big, when it leaves and why; then "Clean up now"', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  const section = page.getByTestId('storage-section');
  await section.scrollIntoViewIfNeeded();
  await page.getByTestId('storage-open').click();
  const list = page.getByTestId('storage-list');
  await expect(list).toBeVisible();
  const due = list.getByTestId('storage-item').filter({ hasText: 'Family Animated Feature' });
  await expect(due).toContainText('Nobody started it — leaves at the next clean-up');
  await expect(due).toContainText('3.2 GB');
  await expect(list.getByTestId('storage-item').filter({ hasText: 'The Long Meridian' })).toContainText(/leaves (in|[A-Z][a-z]{2} \d)/);
  await expect(page.getByTestId('storage-summary')).toContainText('2 titles · 24.2 GB');

  // the title page of something on the NAS says when it leaves
  await page.goto('/title/movie/tmdb-movie-900001');
  await expect(page.getByTestId('title-nas-leaves')).toContainText(/Leaves the NAS (in|at|[A-Z])/);

  await page.goto('/settings');
  await page.getByTestId('storage-open').click();
  await expect(page.getByTestId('storage-cleanup')).toContainText('1 ready to go');
  await page.getByTestId('storage-cleanup').click();
  // confirmation first: nothing has happened yet
  await expect(page.getByText('Clean up the NAS now?')).toBeVisible();
  await expect(page.getByText(/1 item \(3\.2 GB\) will be deleted from the NAS: Family Animated Feature/)).toBeVisible();
  expect(((await (await page.request.get('/__fake/janitor/calls')).json()) as { calls: unknown[] }).calls).toEqual([]);
  await page.getByTestId('storage-cleanup-confirm').click();
  await expect(page.getByText('Removed 1 · freed 3.2 GB')).toBeVisible();
  await expect(page.getByTestId('storage-list').getByTestId('storage-item').filter({ hasText: 'Family Animated Feature' })).toHaveCount(0);
  await expect(page.getByTestId('storage-summary')).toContainText('1 title · 21.0 GB');
  const fake = (await (await page.request.get('/__fake/janitor/calls')).json()) as { calls: { method: string; path: string; query: Record<string, string> }[]; problems: string[]; movies: string[] };
  expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['DELETE /api/v3/movie/61']);
  expect(fake.calls[0].query).toEqual({ deleteFiles: 'true', addImportExclusion: 'false' });
  expect(fake.problems).toEqual([]);
  expect(fake.movies).toEqual(['The Long Meridian']);
});

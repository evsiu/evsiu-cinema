import { expect, type APIRequestContext } from '@playwright/test';

/**
 * The live-fake server is shared by every spec in a CI shard, and a play reports positions upstream (the BFF's own stop
 * when a session is replaced, even when the page's reports are stubbed). Put The Long Meridian (tmdb 900001) back to the
 * fixture's own state (Jellyfin UserData 30:00, no ledger row), so a spec that expects its resume prompt sees it.
 */
export async function resetMeridian(request: APIRequestContext, server = ''): Promise<void> {
  const r = await request.post(`${server}/__fake/progress/reset?item=aaaaaaaabbbbccccddddeeeeeeee0001&tmdb=900001`);
  expect(r.ok()).toBe(true);
}

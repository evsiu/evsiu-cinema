// R5 (sports audit, Dec 2026): live scores at most 15 s behind ESPN. Before the audit a page polled every 30 s and the BFF served copies up to
// 20-30 s old (and an older one while it refreshed), so a score could be about a minute late; golf and racing leaderboards never refreshed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SwrCache } from '../../shared/swr';
import { LIVE_MAX_STALE_MS, LIVE_REFRESH_MS, LIVE_TTL_MS } from '../../shared/sports';

describe('live freshness budget', () => {
  it('poll + cache age + a fetch stays inside 15 s', () => {
    expect(LIVE_REFRESH_MS + LIVE_TTL_MS + 2_000).toBeLessThanOrEqual(15_000);
    expect(LIVE_MAX_STALE_MS).toBeLessThanOrEqual(15_000);
  });
  it('SwrCache never serves a copy older than maxStale: it waits for the fresh one', async () => {
    let now = 0, n = 0;
    const c = new SwrCache(() => now);
    const load = async () => ++n;
    expect(await c.get('k', 6_000, load, 12_000)).toBe(1);
    now = 8_000; // stale but young: served at once, refreshed behind
    expect(await c.get('k', 6_000, load, 12_000)).toBe(1);
    await Promise.resolve();
    now = 60_000; // older than maxStale: wait for the new copy
    expect(await c.get('k', 6_000, load, 12_000)).toBe(3);
  });
  it('a failed refresh of a too-old copy still answers with that copy', async () => {
    let now = 0;
    const c = new SwrCache(() => now);
    await c.get('k', 6_000, async () => 'old', 12_000);
    now = 60_000;
    expect(await c.get('k', 6_000, async () => { throw new Error('espn down'); }, 12_000)).toBe('old');
  });
  it('every live sports page uses the shared refresh (no 30 s timers left)', () => {
    for (const f of ['GamePage.tsx', 'leaguePage.tsx', 'sportsLive.tsx', 'EventPage.tsx']) {
      const s = readFileSync(new URL(`../../web/src/pages/${f}`, import.meta.url), 'utf8');
      expect(s, f).toContain('useLiveRefresh(');
      expect(s, f).not.toMatch(/setInterval\([^)]*30_000/);
    }
  });
});

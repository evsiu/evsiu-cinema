import { describe, expect, it } from 'vitest';
import { SeerrClient } from '../../server/src/upstream/seerr';

describe('SeerrClient.callStats', () => {
  it('counts calls, the last hour and the busiest minute', async () => {
    const f = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
    const c = new SeerrClient('http://seerr', 'k', f);
    for (let i = 0; i < 5; i++) await c.call({ method: 'GET', path: '/discover/movies' });
    const s = c.callStats();
    expect(s.total).toBe(5);
    expect(s.lastHour).toBe(5);
    expect(s.peakPerMinute).toBeGreaterThanOrEqual(1);
    // two hours later the buckets are forgotten, the total is not
    const later = c.callStats(Date.now() + 2 * 3_600_000);
    expect(later.total).toBe(5);
    expect(later.lastHour).toBe(0);
  });
});

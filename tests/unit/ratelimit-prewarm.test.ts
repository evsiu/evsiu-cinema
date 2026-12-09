// Background pre-warm has its own budget: a profile's devices warming pages never use up the person's own Get / Play requests.
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../../server/src/security/ratelimit';

describe('rate limits: prewarm vs request', () => {
  it('spending the whole prewarm burst leaves the request bucket full', () => {
    const l = new RateLimiter(undefined, () => 1_000);
    let refused = 0;
    for (let i = 0; i < 20; i++) if (l.take('prewarm', 'edison')) refused++;
    expect(refused).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) expect(l.take('request', 'edison')).toBe(0);
  });
});

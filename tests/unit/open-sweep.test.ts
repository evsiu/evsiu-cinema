// Open profiles: the Jellyfin password sweep polls fast only while it has work (live zzn swept every 2 min for a month
// with nothing left to clear: /healthz openProfiles.attempts = 20,229, cleared 0, remaining 0).
import { describe, expect, it } from 'vitest';
import { openSweepDelay } from '../../server/src/app';

describe('open-profile password sweep cadence', () => {
  it('every 2 min while a password is left, before the first answer, or after Jellyfin failed', () => {
    expect(openSweepDelay({ remaining: 2 })).toBe(120_000);
    expect(openSweepDelay({ remaining: null })).toBe(120_000);
    expect(openSweepDelay({ remaining: 0, lastError: 'list users: timeout' })).toBe(120_000);
  });
  it('every 6 h once nothing is left', () => {
    expect(openSweepDelay({ remaining: 0 })).toBe(6 * 3_600_000);
  });
});

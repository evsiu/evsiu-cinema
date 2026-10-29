import { describe, expect, it } from 'vitest';
import { DEFAULT_DOWNLOAD_POLICY as P, estimateBytes, expiryAfterPlay, formatRemaining, isExpired, issueExpiry, policyFromEnv, renewedExpiry, toView, type DownloadRecord } from '../../shared/downloads';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const rec = (o: Partial<DownloadRecord> = {}): DownloadRecord => ({ id: 'd1', profile: 'p', titleId: 't', kind: 'movie', title: 'T', deviceId: 'dev', deviceName: 'iPad', quality: 'standard', issuedAt: 0, expiresAt: 14 * DAY, state: 'ready', ...o });

describe('download expiry', () => {
  it('a new copy lasts the unstarted window', () => expect(issueExpiry(1000)).toBe(1000 + 14 * DAY));
  it('first play shortens it to 48 h, never lengthens it', () => {
    const r = rec();
    expect(expiryAfterPlay({ ...r, firstPlayedAt: 2 * DAY }, 2 * DAY)).toBe(2 * DAY + 48 * HOUR);
    // played on day 13: the unstarted end (day 14) is sooner than day 15
    expect(expiryAfterPlay({ ...r, firstPlayedAt: 13 * DAY }, 13 * DAY)).toBe(14 * DAY);
  });
  it('renewing an unwatched copy resets the window but never passes the hard cap', () => {
    expect(renewedExpiry(rec(), 10 * DAY)).toBe(24 * DAY);
    expect(renewedExpiry(rec(), 20 * DAY)).toBeNull(); // already expired
    expect(renewedExpiry(rec({ expiresAt: 25 * DAY }), 20 * DAY)).toBe(30 * DAY); // capped at issue + 30 d
  });
  it('a watched copy cannot be renewed', () => expect(renewedExpiry(rec({ firstPlayedAt: 1 }), 2)).toBeNull());
  it('expired / revoked', () => {
    expect(isExpired(rec(), 14 * DAY - 1)).toBe(false);
    expect(isExpired(rec(), 14 * DAY)).toBe(true);
    expect(isExpired(rec({ revokedAt: 5 }), 6)).toBe(true);
    expect(toView(rec(), 14 * DAY).state).toBe('expired');
    expect(toView(rec({ revokedAt: 1 }), 2).state).toBe('revoked');
  });
  it('words', () => {
    expect(formatRemaining(0)).toBe('Expired');
    expect(formatRemaining(13.5 * DAY)).toBe('13 days left');
    expect(formatRemaining(30 * HOUR)).toBe('1 day left');
    expect(formatRemaining(5 * HOUR)).toBe('5 hours left');
    expect(formatRemaining(10 * 60_000)).toBe('10 min left');
  });
  it('size estimate and env policy', () => {
    expect(Math.round((estimateBytes(7200, 'standard') / 1e9) * 10) / 10).toBe(2.8); // 3.16 Mbps * 7200 s / 8
    expect(policyFromEnv({})).toEqual(P);
    expect(policyFromEnv({ DOWNLOAD_UNSTARTED_DAYS: '7', DOWNLOAD_AFTER_PLAY_HOURS: '0' })).toMatchObject({ unstartedDays: 7, afterPlayHours: 1 });
  });
});

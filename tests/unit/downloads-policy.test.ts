import { describe, expect, it } from 'vitest';
import { DEFAULT_DOWNLOAD_POLICY as P, defaultQualityFor, estimateBytes, expiryLine, pickAfterPlayHours, pickKeepDays, policyFor, wantsRenew, expiryAfterPlay, formatRemaining, isExpired, issueExpiry, policyFromEnv, renewedExpiry, toView, type DownloadRecord } from '../../shared/downloads';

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
    expect(renewedExpiry(rec({ expiresAt: 75 * DAY }), 70 * DAY)).toBe(84 * DAY);
    expect(renewedExpiry(rec({ expiresAt: 85 * DAY }), 84 * DAY)).toBe(90 * DAY); // capped at issue + 90 d
  });
  it('each copy lives by the window the profile chose', () => {
    expect(policyFor({ keepDays: 30, afterPlayHours: 168 }).unstartedDays).toBe(30);
    expect(policyFor({ keepDays: 30, afterPlayHours: 168 }).afterPlayHours).toBe(168);
    expect(policyFor({}).unstartedDays).toBe(14);
    expect(expiryAfterPlay({ expiresAt: 30 * DAY, firstPlayedAt: DAY }, DAY, policyFor({ afterPlayHours: 168 }))).toBe(8 * DAY);
    expect(pickKeepDays(30)).toBe(30);
    expect(pickKeepDays(999)).toBeUndefined();
    expect(pickAfterPlayHours('168')).toBe(168);
    expect(pickAfterPlayHours(5)).toBeUndefined();
  });
  it('renews an unwatched copy only after a day of its window is used', () => {
    expect(wantsRenew(rec(), 12 * HOUR)).toBe(false);
    expect(wantsRenew(rec(), 2 * DAY)).toBe(true);
    expect(wantsRenew(rec({ firstPlayedAt: DAY }), 2 * DAY)).toBe(false);
    expect(wantsRenew(rec(), 15 * DAY)).toBe(false);
  });
  it('device default quality and the expiry line', () => {
    expect(defaultQualityFor({ phone: true })).toBe('standard');
    expect(defaultQualityFor({})).toBe('high');
    expect(defaultQualityFor({ saveData: true })).toBe('small');
    expect(expiryLine(14, 48)).toMatch(/^Expires 14 days after you save it, or 2 days after you start watching\./);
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

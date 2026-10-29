// Downloads & offline mode — types and the expiry rules (pure; unit tested in tests/unit/downloads-policy.test.ts).
//
// A download is a time-limited copy of one movie / episode on ONE device (the NAS keeps nothing: the file is cut from the
// normal stream, so Radarr/Sonarr/the janitor are unaffected once it has been delivered). Like the big streaming
// services, a copy has two clocks:
//   unstartedDays   — how long it may sit unwatched          (default 14 days; the hard cap from the day it was made is 30)
//   afterPlayHours  — how long it stays after you first press Play (default 48 h)
// The earlier clock wins. The server holds the licence (who, what, when it ends, revoked or not); the device enforces it
// even with no network (its stored copy carries the same end time) and deletes the bytes when it passes.
export type DownloadQuality = 'small' | 'standard' | 'high';
export type DownloadState = 'issued' | 'ready' | 'expired' | 'revoked' | 'failed';

export interface DownloadPolicy {
  unstartedDays: number;
  afterPlayHours: number;
  maxPerProfile: number;
  /** a copy is never valid longer than this after it was made, however often it is renewed */
  hardCapDays: number;
}

export const DEFAULT_DOWNLOAD_POLICY: DownloadPolicy = { unstartedDays: 14, afterPlayHours: 48, maxPerProfile: 30, hardCapDays: 30 };

/** video bitrate ceilings: roughly 1.5 / 2.8 / 5.5 GB for a two-hour film */
export const DOWNLOAD_QUALITY: Record<DownloadQuality, { label: string; mbps: number; blurb: string }> = {
  small: { label: 'Smaller', mbps: 1.5, blurb: 'about 1.5 GB for a two-hour film' },
  standard: { label: 'Standard', mbps: 3, blurb: 'about 2.8 GB for a two-hour film' },
  high: { label: 'High', mbps: 6, blurb: 'about 5.5 GB for a two-hour film' },
};
export const DEFAULT_DOWNLOAD_QUALITY: DownloadQuality = 'standard';

export interface DownloadRecord {
  id: string;
  profile: string;
  titleId: string;
  episodeId?: string;
  kind: 'movie' | 'show';
  title: string;
  subtitle?: string;
  poster?: string;
  deviceId: string;
  deviceName: string;
  quality: DownloadQuality;
  issuedAt: number;
  /** when the copy stops working (ms since epoch) */
  expiresAt: number;
  firstPlayedAt?: number;
  completedAt?: number;
  bytes?: number;
  durationSec?: number;
  revokedAt?: number;
  state: DownloadState;
}

export interface DownloadView extends DownloadRecord {
  /** ms until expiry (≤ 0 once expired) */
  remainingMs: number;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const issueExpiry = (now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number => now + p.unstartedDays * DAY;

/** the end time after the first Play: the sooner of the current end and (first play + afterPlayHours) */
export const expiryAfterPlay = (rec: Pick<DownloadRecord, 'expiresAt' | 'firstPlayedAt'>, now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number =>
  Math.min(rec.expiresAt, (rec.firstPlayedAt ?? now) + p.afterPlayHours * HOUR);

/** renew an unwatched copy: a fresh unstarted window, never past the hard cap; a watched copy can't be renewed (download again) */
export function renewedExpiry(rec: Pick<DownloadRecord, 'issuedAt' | 'firstPlayedAt' | 'expiresAt'>, now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number | null {
  if (rec.firstPlayedAt || now >= rec.expiresAt) return null;
  return Math.max(rec.expiresAt, Math.min(rec.issuedAt + p.hardCapDays * DAY, now + p.unstartedDays * DAY));
}

export const isExpired = (rec: Pick<DownloadRecord, 'expiresAt' | 'revokedAt'>, now: number): boolean => !!rec.revokedAt || now >= rec.expiresAt;

export const stateAt = (rec: DownloadRecord, now: number): DownloadState => (rec.revokedAt ? 'revoked' : now >= rec.expiresAt ? 'expired' : rec.state === 'expired' || rec.state === 'revoked' ? rec.state : rec.state);

export const toView = (rec: DownloadRecord, now: number): DownloadView => ({ ...rec, state: stateAt(rec, now), remainingMs: rec.expiresAt - now });

/** "13 days left", "6 hours left", "42 min left", "Expired" */
export function formatRemaining(ms: number): string {
  if (ms <= 0) return 'Expired';
  if (ms >= 2 * DAY) return `${Math.floor(ms / DAY)} days left`;
  if (ms >= DAY) return '1 day left';
  if (ms >= 2 * HOUR) return `${Math.floor(ms / HOUR)} hours left`;
  if (ms >= HOUR) return '1 hour left';
  return `${Math.max(1, Math.ceil(ms / 60_000))} min left`;
}

/** estimated bytes for a given runtime at a quality (video ceiling + 160 kbps audio) */
export const estimateBytes = (durationSec: number, q: DownloadQuality): number => Math.round(((DOWNLOAD_QUALITY[q].mbps * 1e6 + 160_000) * durationSec) / 8);

export const policyFromEnv = (env: Record<string, string | undefined>): DownloadPolicy => {
  const n = (v: string | undefined, d: number, lo: number, hi: number) => {
    const x = Number(v);
    return Number.isFinite(x) && v !== undefined && v !== '' ? Math.min(hi, Math.max(lo, x)) : d;
  };
  const d = DEFAULT_DOWNLOAD_POLICY;
  return {
    unstartedDays: n(env.DOWNLOAD_UNSTARTED_DAYS, d.unstartedDays, 1, 60),
    afterPlayHours: n(env.DOWNLOAD_AFTER_PLAY_HOURS, d.afterPlayHours, 1, 24 * 14),
    maxPerProfile: n(env.DOWNLOAD_MAX_PER_PROFILE, d.maxPerProfile, 1, 200),
    hardCapDays: n(env.DOWNLOAD_HARD_CAP_DAYS, d.hardCapDays, 1, 90),
  };
};

// Downloads & offline mode — types and the expiry rules (pure; unit tested in tests/unit/downloads-policy.test.ts).
//
// A download is a time-limited copy of one movie / episode on ONE device (the NAS keeps nothing: the file is cut from the
// normal stream, so Radarr/Sonarr/the janitor are unaffected once it has been delivered). Like the big streaming
// services, a copy has two clocks:
//   unstartedDays   — how long it may sit unwatched          (default 14 days; Settings › Downloads: 7 / 14 / 30)
//   afterPlayHours  — how long it stays after you first press Play (default 48 h; Settings: 2 or 7 days)
// The earlier clock wins. An unwatched copy renews by itself whenever the device is online (a fresh unstarted window), up to
// the hard cap from the day it was made (90 days), like the streaming services' "renew download". The server holds the licence (who, what, when it ends, revoked or not); the device enforces it
// even with no network (its stored copy carries the same end time) and deletes the bytes when it passes.
export type DownloadQuality = 'small' | 'standard' | 'high' | 'original';
export type DownloadState = 'issued' | 'ready' | 'expired' | 'revoked' | 'failed';

export interface DownloadPolicy {
  unstartedDays: number;
  afterPlayHours: number;
  maxPerProfile: number;
  /** a copy is never valid longer than this after it was made, however often it is renewed */
  hardCapDays: number;
}

export const DEFAULT_DOWNLOAD_POLICY: DownloadPolicy = { unstartedDays: 14, afterPlayHours: 48, maxPerProfile: 30, hardCapDays: 90 };

/** the choices Settings › Downloads offers (per profile; each copy keeps the values it was saved with) */
export const DOWNLOAD_KEEP_DAYS = [7, 14, 30] as const;
export const DOWNLOAD_AFTER_PLAY_HOURS = [48, 168] as const;

/** video bitrate ceilings: roughly 1.5 / 2.8 / 5.5 GB for a two-hour film. `original` has none: the video is copied as it is when the device
 *  can play it (no re-encode); its mbps is only a guess for the size line when the file's real size is not known */
export const DOWNLOAD_QUALITY: Record<DownloadQuality, { label: string; mbps: number; blurb: string; uncapped?: boolean }> = {
  small: { label: 'Smaller', mbps: 1.5, blurb: 'about 1.5 GB for a two-hour film' },
  standard: { label: 'Standard', mbps: 3, blurb: 'about 2.8 GB for a two-hour film' },
  high: { label: 'High', mbps: 6, blurb: 'about 5.5 GB for a two-hour film' },
  original: { label: 'Original', mbps: 16, blurb: 'same picture as streaming, the largest file', uncapped: true },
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
  /** this copy's own windows (the profile's setting when it was saved); absent = the server policy */
  keepDays?: number;
  afterPlayHours?: number;
}

export interface DownloadView extends DownloadRecord {
  /** where this profile is in the title (watched on any device, any way): the copy starts from there when it is newer than its own spot */
  resume?: { positionSec: number; at: number };
  /** ms until expiry (≤ 0 once expired) */
  remainingMs: number;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const issueExpiry = (now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number => now + p.unstartedDays * DAY;

/** the policy one copy lives by: the server's, with the copy's own windows (from the profile's setting) where it has them */
export const policyFor = (rec: Pick<DownloadRecord, 'keepDays' | 'afterPlayHours'>, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): DownloadPolicy => ({
  ...p,
  unstartedDays: rec.keepDays ? Math.min(p.hardCapDays, Math.max(1, rec.keepDays)) : p.unstartedDays,
  afterPlayHours: rec.afterPlayHours ? Math.min(24 * 14, Math.max(1, rec.afterPlayHours)) : p.afterPlayHours,
});

/** clamp what a client asks for to the choices Settings offers (anything else = the server default) */
export const pickKeepDays = (v: unknown): number | undefined => (DOWNLOAD_KEEP_DAYS as readonly number[]).includes(Number(v)) ? Number(v) : undefined;
export const pickAfterPlayHours = (v: unknown): number | undefined => (DOWNLOAD_AFTER_PLAY_HOURS as readonly number[]).includes(Number(v)) ? Number(v) : undefined;

/** an unwatched copy is renewed while online once it has used up a day of its window (so a sync every few minutes is no traffic) */
export function wantsRenew(rec: Pick<DownloadRecord, 'issuedAt' | 'firstPlayedAt' | 'expiresAt' | 'revokedAt' | 'keepDays' | 'afterPlayHours'>, now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): boolean {
  if (rec.firstPlayedAt || rec.revokedAt || now >= rec.expiresAt) return false;
  const end = renewedExpiry(rec, now, policyFor(rec, p));
  return end !== null && end - rec.expiresAt >= DAY;
}

/** "Expires 14 days after you save it, or 2 days after you start watching." */
export function expiryLine(keepDays: number, afterPlayHours: number): string {
  const after = afterPlayHours % 24 === 0 ? `${afterPlayHours / 24} ${afterPlayHours === 24 ? 'day' : 'days'}` : `${afterPlayHours} hours`;
  return `Expires ${keepDays} days after you save it, or ${after} after you start watching. Unwatched downloads renew when you're online.`;
}

/** the quality a Download starts on for a device (the person can pick another): phones get Standard (a small screen, little
 *  storage), Data Saver gets Smaller, everything else High */
export function defaultQualityFor(d: { phone?: boolean; saveData?: boolean }): DownloadQuality {
  if (d.saveData) return 'small';
  return d.phone ? 'standard' : 'high';
}

/** the end time after the first Play: the sooner of the current end and (first play + afterPlayHours) */
export const expiryAfterPlay = (rec: Pick<DownloadRecord, 'expiresAt' | 'firstPlayedAt'>, now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number =>
  Math.min(rec.expiresAt, (rec.firstPlayedAt ?? now) + p.afterPlayHours * HOUR);

/** renew an unwatched copy: a fresh unstarted window, never past the hard cap; a watched copy can't be renewed (download again) */
export function renewedExpiry(rec: Pick<DownloadRecord, 'issuedAt' | 'firstPlayedAt' | 'expiresAt'>, now: number, p: DownloadPolicy = DEFAULT_DOWNLOAD_POLICY): number | null {
  if (rec.firstPlayedAt || now >= rec.expiresAt) return null;
  return Math.max(rec.expiresAt, Math.min(rec.issuedAt + p.hardCapDays * DAY, now + p.unstartedDays * DAY));
}

export const isExpired = (rec: Pick<DownloadRecord, 'expiresAt' | 'revokedAt'>, now: number): boolean => !!rec.revokedAt || now >= rec.expiresAt;

const stateAt = (rec: DownloadRecord, now: number): DownloadState => (rec.revokedAt ? 'revoked' : now >= rec.expiresAt ? 'expired' : rec.state === 'expired' || rec.state === 'revoked' ? rec.state : rec.state);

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

/** estimated bytes for a given runtime at a quality (video ceiling + 160 kbps audio; `sourceMbps` = the file's whole bitrate) */
export const estimateBytes = (durationSec: number, q: DownloadQuality, sourceMbps?: number): number => {
  const cap = DOWNLOAD_QUALITY[q];
  // the file itself is the size of an original copy, when it is known
  const mbps = cap.uncapped && sourceMbps && sourceMbps > 0 ? sourceMbps : cap.mbps + 0.16;
  return Math.round((mbps * 1e6 * durationSec) / 8);
};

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

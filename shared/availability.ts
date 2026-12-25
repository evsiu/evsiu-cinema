// Seerr media status → evsiu availability.
// Status codes verified against seerr-team/seerr server/constants/media.ts (the OpenAPI description is out of date:
// it lists 6 = DELETED, the code has 6 = BLOCKLISTED, 7 = DELETED). See TESTING.md.
import type { Availability } from './types';

export const MediaStatus = {
  UNKNOWN: 1,
  PENDING: 2,
  PROCESSING: 3,
  PARTIALLY_AVAILABLE: 4,
  AVAILABLE: 5,
  BLOCKLISTED: 6,
  DELETED: 7,
} as const;

export const RequestStatus = {
  PENDING: 1,
  APPROVED: 2,
  DECLINED: 3,
  FAILED: 4,
  COMPLETED: 5,
} as const;

export interface SeerrDownloadItem {
  size: number;
  sizeLeft: number;
  timeLeft?: string;
  estimatedCompletionTime?: string;
  status?: string;
}

export interface SeerrMediaInfoLike {
  status?: number;
  status4k?: number;
  downloadStatus?: SeerrDownloadItem[];
  requests?: { status: number; createdAt?: string }[];
  jellyfinMediaId?: string | null;
}

/** Parse "01:02:03" / "2m" / "00:45" style Radarr/Sonarr timeLeft into seconds. */
export function parseTimeLeft(s?: string): number | undefined {
  if (!s) return undefined;
  const parts = s.split(':').map(Number);
  if (parts.every((n) => !Number.isNaN(n))) {
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  const m = s.match(/(\d+)\s*m/);
  return m ? Number(m[1]) * 60 : undefined;
}

export function downloadProgress(items?: SeerrDownloadItem[]): { progress: number; etaSec?: number } | undefined {
  if (!items?.length) return undefined;
  const size = items.reduce((a, d) => a + (d.size || 0), 0);
  const left = items.reduce((a, d) => a + (d.sizeLeft || 0), 0);
  const progress = size > 0 ? Math.max(0, Math.min(1, 1 - left / size)) : 0;
  const etas = items.map((d) => parseTimeLeft(d.timeLeft)).filter((x): x is number => x !== undefined);
  return { progress, etaSec: etas.length ? Math.max(...etas) : undefined };
}

/**
 * @param inLibrary whether we positively matched the title to a Jellyfin item (source of truth for "Ready")
 */
export function availabilityFromSeerr(media: SeerrMediaInfoLike | undefined | null, inLibrary = false, kind: 'movie' | 'show' = 'movie'): Availability {
  if (inLibrary) {
    if (kind === 'show' && media?.status === MediaStatus.PARTIALLY_AVAILABLE) return { state: 'partial' };
    return { state: 'ready' };
  }
  const latestReq = media?.requests?.length
    ? [...media.requests].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0]
    : undefined;
  switch (media?.status) {
    case MediaStatus.AVAILABLE:
      // Seerr says available but Jellyfin has not surfaced it yet (library scan pending)
      return { state: 'preparing', progress: 0.95, note: 'Adding to library' };
    case MediaStatus.PARTIALLY_AVAILABLE:
      return { state: kind === 'show' ? 'partial' : 'preparing', progress: kind === 'show' ? undefined : 0.9 };
    case MediaStatus.PROCESSING: {
      const dl = downloadProgress(media.downloadStatus);
      return { state: 'preparing', progress: dl?.progress ?? 0.1, etaSec: dl?.etaSec };
    }
    case MediaStatus.PENDING:
      if (latestReq?.status === RequestStatus.DECLINED) return { state: 'unavailable', note: 'Declined' };
      return { state: 'requested' };
    case MediaStatus.BLOCKLISTED:
      return { state: 'unavailable', note: 'Blocklisted' };
    case MediaStatus.DELETED:
    case MediaStatus.UNKNOWN:
    case undefined:
    default:
      if (latestReq?.status === RequestStatus.FAILED) return { state: 'ondemand', note: 'Last attempt failed' };
      if (latestReq?.status === RequestStatus.DECLINED) return { state: 'unavailable', note: 'Declined' };
      return { state: 'ondemand', etaSec: 60 };
  }
}

/**
 * The words for "can I watch this now?", the same everywhere: Ready (it plays now), On demand (the server gets it first, then it plays),
 * Getting ready (it is on its way). Never "Get" (Edison's rule: no Get / download wording outside the Download button) and never
 * "Available", which reads as "on the NAS already".
 */
export function availabilityLabel(a: Availability): string {
  switch (a.state) {
    case 'ready':
      return 'Ready';
    case 'partial':
      return 'Partly ready';
    case 'ondemand':
      return a.note ? `On demand · ${a.note}` : 'On demand';
    case 'preparing':
      return 'Getting ready';
    case 'requested':
      return 'Requested';
    case 'unavailable':
    default:
      return a.note ?? 'Unavailable';
  }
}

export function isPlayable(a: Availability): boolean {
  return a.state === 'ready' || a.state === 'partial';
}

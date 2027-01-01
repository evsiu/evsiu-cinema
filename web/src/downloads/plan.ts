// What a Download press would save, and whether it is safe to: pure helpers (unit tested in tests/unit/download-plan.test.ts).
// A download is a copy on THIS device cut from the normal stream; the NAS keeps nothing (shared/downloads.ts), so the
// storage that can run out is the device's. The guard here refuses a plan that would leave the device less than a reserve free.
import { DEFAULT_DOWNLOAD_POLICY, estimateBytes, type DownloadQuality } from '../../../shared/downloads';
import { isUnreleased } from '../../../shared/release-gate';
import type { Episode, Profile, TitleDetail } from '../../../shared/types';
import { pickSeasons } from '../data/specials';
import type { LocalDownload } from './store';

export type DlScope = { kind: 'movie' } | { kind: 'episode'; episodeId: string } | { kind: 'season'; season: number } | { kind: 'all'; manage?: boolean };

export interface DlTarget {
  /** undefined for a film */
  episodeId?: string;
  /** "S2 E4" / the title */
  label: string;
  durationSec: number;
  bytes: number;
  /** not on the NAS yet: it is fetched there first (the normal on-demand path), then saved; the NAS lets it go again by its own rules */
  fetch?: boolean;
}

export interface DlPlan {
  targets: DlTarget[];
  bytes: number;
  /** targets that are not on the NAS yet: fetched there first, then saved */
  notOnNas: number;
  /** episodes that have not aired */
  notOut: number;
}

const FALLBACK_MOVIE_MIN = 110;
const FALLBACK_EPISODE_MIN = 45;

/** the file's whole bitrate, when the page knows it (films): the size of an Original copy */
const sourceMbps = (t: TitleDetail, durationSec: number): number | undefined => (t.kind !== 'movie' ? undefined : t.source?.sizeGb ? (t.source.sizeGb * 8000) / durationSec : t.source?.bitrateMbps);

/** who sees the Download controls: Kids profiles and guests never do (admin and regular profiles do) */
export const canDownloadProfile = (p: (Pick<Profile, 'isKids' | 'id'> & { isGuest?: boolean }) | null | undefined): boolean => !!p && !p.isKids && !p.isGuest && !/^(u-)?guest/i.test(p.id);

const aired = (e: Episode, now: number): boolean => !isUnreleased(e, now) && (!!e.listed || !e.airDate || new Date(e.airDate).getTime() <= now);

export function planDownload(t: TitleDetail, scope: DlScope, quality: DownloadQuality, now: number = Date.now()): DlPlan {
  if (t.kind === 'movie' || scope.kind === 'movie') {
    if (isUnreleased(t, now) || t.availability?.state === 'unavailable') return { targets: [], bytes: 0, notOnNas: 0, notOut: isUnreleased(t, now) ? 1 : 0 };
    const durationSec = (t.runtimeMin || FALLBACK_MOVIE_MIN) * 60;
    const mbps = sourceMbps(t, durationSec);
    const bytes = estimateBytes(durationSec, quality, mbps);
    const fetch = !!t.availability && t.availability.state !== 'ready';
    return { targets: [{ label: t.title, durationSec, bytes, ...(fetch ? { fetch } : {}) }], bytes, notOnNas: fetch ? 1 : 0, notOut: 0 };
  }
  // ("all" is the seasons: a special is saved by itself)
  const seasons = (scope.kind === 'all' ? t.seasons ?? [] : pickSeasons(t)).filter((s) => scope.kind === 'all' || (scope.kind === 'season' && s.number === scope.season) || (scope.kind === 'episode' && s.episodes.some((e) => e.id === scope.episodeId)));
  const targets: DlTarget[] = [];
  let notOnNas = 0;
  let notOut = 0;
  for (const s of seasons) {
    for (const e of s.episodes) {
      if (scope.kind === 'episode' && e.id !== scope.episodeId) continue;
      if (!aired(e, now)) notOut++;
      else if (e.availability.state === 'unavailable') continue;
      else {
        const durationSec = (e.runtimeMin || FALLBACK_EPISODE_MIN) * 60;
        const fetch = e.availability.state !== 'ready';
        if (fetch) notOnNas++;
        targets.push({ episodeId: e.id, label: `S${e.season} E${e.number}`, durationSec, bytes: estimateBytes(durationSec, quality), ...(fetch ? { fetch } : {}) });
      }
    }
  }
  return { targets, bytes: targets.reduce((n, x) => n + x.bytes, 0), notOnNas, notOut };
}

export interface Storage {
  used: number;
  quota: number;
}

/** keep at least this much free on the device: 1 GB or 5 % of what the browser lets the origin use, whichever is more */
export const storageReserve = (quota: number): number => Math.max(1e9, Math.round(quota * 0.05));

export type PlanVerdict = { ok: true; free?: number } | { ok: false; code: 'nothing' | 'limit' | 'space'; free?: number; message: string; };

const gb = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** can this plan be saved? `live` = copies that still count against the profile's limit (the server enforces the same number) */
export function checkPlan(plan: DlPlan, storage: Storage | null, live: number, max: number = DEFAULT_DOWNLOAD_POLICY.maxPerProfile, where = 'this device'): PlanVerdict {
  const free = storage && storage.quota > 0 ? Math.max(0, storage.quota - storage.used) : undefined;
  if (!plan.targets.length) return { ok: false, code: 'nothing', free, message: plan.notOut ? 'Nothing here is out yet.' : 'Everything here is already downloaded.' };
  if (live + plan.targets.length > max) return { ok: false, code: 'limit', free, message: `You can keep ${max} downloads at a time and have ${live}. Delete some, or download a single season.` };
  if (free !== undefined && storage && plan.bytes > free - storageReserve(storage.quota)) {
    return { ok: false, code: 'space', free, message: `Not enough space on ${where}. This needs about ${gb(plan.bytes)} and about ${gb(Math.max(0, free - storageReserve(storage.quota)))} is available.` };
  }
  return { ok: true, free };
}

const SMALLER: Record<DownloadQuality, DownloadQuality[]> = { high: ['standard', 'small'], standard: ['small'], small: [], original: ['high', 'standard', 'small'] };

/** the best smaller quality whose plan would fit, for the out-of-space note's one offer (the person decides) */
export function smallerThatFits(plan: DlPlan, quality: DownloadQuality, storage: Storage | null): { quality: DownloadQuality; bytes: number } | null {
  if (!storage || storage.quota <= 0) return null;
  const room = Math.max(0, storage.quota - storage.used) - storageReserve(storage.quota);
  for (const q of SMALLER[quality]) {
    const bytes = plan.targets.reduce((n, x) => n + estimateBytes(x.durationSec, q), 0);
    if (bytes <= room) return { quality: q, bytes };
  }
  return null;
}

export type DlState =
  | { kind: 'none' }
  | { kind: 'working'; progress: number; id?: string; /** not being saved yet: waiting its turn, or still being fetched on the server */ phase?: 'waiting' | 'preparing' }
  | { kind: 'paused'; progress: number; id: string; space: boolean }
  | { kind: 'done'; id: string }
  | { kind: 'failed'; id: string; error: string };

/** the state of one film / episode among this device's local copies (`pending` = started a moment ago, the engine has no row yet) */
export function stateFor(items: LocalDownload[], titleId: string, episodeId: string | undefined, pending: ReadonlyMap<string, 'waiting' | 'preparing' | 'starting'> = new Map()): DlState {
  const mine = items.filter((d) => d.rec.titleId === titleId && (d.rec.episodeId ?? '') === (episodeId ?? ''));
  const live = mine.find((d) => d.status === 'done') ?? mine.find((d) => d.status === 'downloading' || d.status === 'queued') ?? mine.find((d) => d.status === 'paused');
  if (live) return live.status === 'done' ? { kind: 'done', id: live.rec.id } : live.status === 'paused' ? { kind: 'paused', progress: live.progress, id: live.rec.id, space: live.reason === 'space' } : { kind: 'working', progress: live.progress, id: live.rec.id };
  const phase = pending.get(`${titleId}|${episodeId ?? ''}`);
  if (phase) return { kind: 'working', progress: 0, ...(phase === 'starting' ? {} : { phase }) };
  const bad = mine.find((d) => d.status === 'error');
  return bad ? { kind: 'failed', id: bad.rec.id, error: bad.error ?? 'Download failed' } : { kind: 'none' };
}

/** "3 of 8 saved" over the episodes of a scope */
export function summarize(states: DlState[]): { done: number; working: number; paused: number; failed: number; total: number } {
  const n = (k: DlState['kind']) => states.filter((s) => s.kind === k).length;
  return { done: n('done'), working: n('working'), paused: n('paused'), failed: n('failed'), total: states.length };
}

export const fmtSize = gb;

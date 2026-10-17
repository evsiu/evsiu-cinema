// "Leaving Soon" from Maintainerr (live mode). Maintainerr has no published OpenAPI document; the calls below follow its
// source at Maintainerr/Maintainerr@ad3911b8 (3.30.1):
//   GET /api/collections                       apps/server/src/modules/collections/collections.controller.ts getCollections
//                                              → Collection[] (+ media preview, mediaCount): id, title, isActive, type,
//                                                deleteAfterDays, …  (entities/collection.entities.ts)
//   GET /api/collections/media?collectionId=N  getMediaInCollection → CollectionMedia[]: mediaServerId (the Jellyfin
//                                                item id), tmdbId, tvdbId, addDate (entities/collection_media.entities.ts)
// An item leaves at addDate + deleteAfterDays (media-item-enrichment.service.ts: `expiresAt = addDate + deleteAfterDays * day`).
// Maintainerr's API has no authentication of its own; MAINTAINERR_API_KEY is sent as X-Api-Key for a reverse proxy
// that adds one. Config: MAINTAINERR_URL (e.g. http://maintainerr:6246).

export interface MaintainerrCollection {
  id: number;
  title: string;
  isActive: boolean;
  type?: string;
  deleteAfterDays?: number | null;
}

export interface MaintainerrMedia {
  id?: number;
  collectionId: number;
  mediaServerId: string;
  tmdbId?: number | null;
  tvdbId?: number | null;
  addDate: string;
}

export interface LeavingItem {
  mediaServerId: string;
  tmdbId?: number;
  tvdbId?: number;
  /** ISO date-time Maintainerr acts on it */
  leavingOn: string;
  collection: string;
  type: string;
}

const DAY = 86_400_000;

/** .NET/TypeORM dates without a zone are UTC */
const utc = (s: string): number => Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);

export function leavingFrom(cols: MaintainerrCollection[], mediaByCollection: Map<number, MaintainerrMedia[]>, now: number, withinDays = 14): LeavingItem[] {
  const out = new Map<string, LeavingItem>();
  for (const c of cols) {
    if (!c.isActive || !c.deleteAfterDays || c.deleteAfterDays <= 0) continue;
    for (const m of mediaByCollection.get(c.id) ?? []) {
      const added = utc(m.addDate);
      if (!Number.isFinite(added) || !m.mediaServerId) continue;
      const at = added + c.deleteAfterDays * DAY;
      // already due (Maintainerr runs on its own schedule) counts as "leaving today"
      if (at > now + withinDays * DAY) continue;
      const leavingOn = new Date(Math.max(at, now)).toISOString();
      const prev = out.get(m.mediaServerId);
      if (!prev || leavingOn < prev.leavingOn) out.set(m.mediaServerId, { mediaServerId: m.mediaServerId, tmdbId: m.tmdbId ?? undefined, tvdbId: m.tvdbId ?? undefined, leavingOn, collection: c.title, type: c.type ?? 'movie' });
    }
  }
  return [...out.values()].sort((a, b) => a.leavingOn.localeCompare(b.leavingOn));
}

export class MaintainerrClient {
  private cached: { at: number; p: Promise<LeavingItem[]> } | null = null;
  constructor(readonly url: string, private apiKey: string | undefined, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): MaintainerrClient | null {
    return env.MAINTAINERR_URL ? new MaintainerrClient(env.MAINTAINERR_URL.replace(/\/$/, ''), env.MAINTAINERR_API_KEY || undefined, fetchImpl) : null;
  }

  private async get<T>(path: string): Promise<T> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    try {
      const r = await this.fetchImpl(`${this.url}${path}`, { headers: { accept: 'application/json', ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {}) }, signal: ctl.signal });
      if (!r.ok) throw new Error(`Maintainerr ${path} → HTTP ${r.status}`);
      return (await r.json()) as T;
    } finally {
      clearTimeout(t);
    }
  }

  /** everything leaving within `withinDays` (cached 10 min; Maintainerr's rules run hourly at most) */
  leaving(withinDays = 14): Promise<LeavingItem[]> {
    if (this.cached && this.now() - this.cached.at < 10 * 60_000) return this.cached.p;
    const p = (async () => {
      const cols = (await this.get<MaintainerrCollection[]>('/api/collections')).filter((c) => c.isActive && (c.deleteAfterDays ?? 0) > 0);
      const media = new Map<number, MaintainerrMedia[]>();
      await Promise.all(cols.map(async (c) => media.set(c.id, (await this.get<MaintainerrMedia[] | null>(`/api/collections/media?collectionId=${c.id}`)) ?? [])));
      return leavingFrom(cols, media, this.now(), withinDays);
    })();
    this.cached = { at: this.now(), p };
    p.catch(() => (this.cached = null));
    return p;
  }
}

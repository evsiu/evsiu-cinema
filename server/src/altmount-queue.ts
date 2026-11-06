// AltMount's own queue, read through its SABnzbd-compatible endpoint (/sabnzbd/api, docs/altmount-pipeline-research.md 2.5).
// Two jobs, both best effort (an unreachable AltMount is "nothing known", never an error):
//   1. position(): where a release waits in AltMount's queue (imports are serial) and its own percentage, for the Preparing screen
//      (PrepareEvent.queue / PrepareEvent.sub). The arr's queue row already carries size / sizeleft; this adds the position and
//      fills in when the arr row lags.
//   2. remove(): Cancel. The arr removes its queue row with removeFromClient, but a grab the arr has not queued yet, or a client that
//      ignores the delete, leaves the import running. The ids come from the arr (queue rows' downloadId and recent `grabbed` history of
//      the cancelled item): only those slots are deleted, never anything else in AltMount's queue.
//
// SAB API used (standard): GET ?mode=queue&output=json -> { queue: { slots: [{ nzo_id, filename, status, percentage, mb, mbleft, index, cat }] } }
//                          GET ?mode=queue&name=delete&value=<nzo_id>[,<nzo_id>]
// Not verified against a live AltMount (none available): the slot field names follow the SABnzbd API; the parser tolerates missing ones.
// ALTMOUNT_QUEUE=off disables both; needs ALTMOUNT_URL and ALTMOUNT_API_KEY (the same as the completion watcher).

export interface AltQueueSlot {
  nzoId: string;
  status: string;
  /** 0..1 when AltMount reports it */
  pct?: number;
  mb?: number;
  mbLeft?: number;
  /** position in the list, 0 = first */
  index: number;
  category?: string;
}

export interface AltQueuePosition {
  /** releases in front of this one */
  ahead: number;
  total: number;
  slot: AltQueueSlot;
}

export interface AltQueueConfig {
  url: string;
  apiKey: string;
  timeoutMs: number;
}

/** Sonarr / Radarr store the client's id, sometimes with a client prefix ("SABnzbd_nzo_1"): compare without it */
export const normNzo = (id: string | null | undefined): string => String(id ?? '').trim().replace(/^SABnzbd_/i, '').toLowerCase();

const n = (v: unknown): number | undefined => {
  const x = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(x) ? x : undefined;
};

export class AltMountQueue {
  private cache?: { at: number; slots: AltQueueSlot[] };
  readonly counters = { reads: 0, errors: 0, removed: 0 };
  constructor(readonly cfg: AltQueueConfig, private readonly fetchImpl: typeof fetch = fetch, private readonly now: () => number = Date.now, private readonly ttlMs = 1500) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): AltMountQueue | undefined {
    if ((env.ALTMOUNT_QUEUE ?? 'on').toLowerCase() === 'off') return undefined;
    const url = (env.ALTMOUNT_URL ?? '').trim().replace(/\/+$/, '');
    const apiKey = (env.ALTMOUNT_API_KEY ?? '').trim();
    if (!url || !apiKey) return undefined;
    return new AltMountQueue({ url, apiKey, timeoutMs: Number(env.ALTMOUNT_TIMEOUT_SEC ?? 5) * 1000 }, fetchImpl);
  }

  private async call(params: Record<string, string>): Promise<unknown> {
    const qs = new URLSearchParams({ output: 'json', apikey: this.cfg.apiKey, ...params });
    const r = await this.fetchImpl(`${this.cfg.url}/sabnzbd/api?${qs}`, { headers: { 'X-API-Key': this.cfg.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
    if (!r.ok) throw new Error(`AltMount queue HTTP ${r.status}`);
    return r.json();
  }

  /** the queue (cached 1.5 s so a poll every 2 s is one read); [] when AltMount does not answer */
  async slots(fresh = false): Promise<AltQueueSlot[]> {
    const t = this.now();
    if (!fresh && this.cache && t - this.cache.at < this.ttlMs) return this.cache.slots;
    try {
      this.counters.reads++;
      const j = (await this.call({ mode: 'queue' })) as { queue?: { slots?: Record<string, unknown>[] } };
      const slots: AltQueueSlot[] = (j.queue?.slots ?? []).map((s, i) => {
        const p = n(s.percentage);
        return { nzoId: String(s.nzo_id ?? ''), status: String(s.status ?? ''), pct: p === undefined ? undefined : Math.min(1, Math.max(0, p / 100)), mb: n(s.mb), mbLeft: n(s.mbleft), index: n(s.index) ?? i, category: s.cat === undefined ? undefined : String(s.cat) };
      }).filter((s) => s.nzoId);
      slots.sort((a, b) => a.index - b.index);
      this.cache = { at: t, slots };
      return slots;
    } catch {
      this.counters.errors++;
      // do not hammer a dead AltMount: remember the failure for the ttl
      this.cache = { at: t, slots: [] };
      return [];
    }
  }

  /** where this download waits (undefined = not in AltMount's queue: finished, or unknown) */
  async position(downloadId: string | null | undefined): Promise<AltQueuePosition | undefined> {
    const id = normNzo(downloadId);
    if (!id) return undefined;
    const slots = await this.slots();
    const i = slots.findIndex((s) => normNzo(s.nzoId) === id);
    return i < 0 ? undefined : { ahead: i, total: slots.length, slot: slots[i]! };
  }

  /** delete these downloads from AltMount's queue (only the ones it still lists); returns how many were removed */
  async remove(ids: (string | null | undefined)[]): Promise<number> {
    const want = new Set(ids.map(normNzo).filter(Boolean));
    if (!want.size) return 0;
    const slots = await this.slots(true);
    const hit = slots.filter((s) => want.has(normNzo(s.nzoId)));
    if (!hit.length) return 0;
    try {
      await this.call({ mode: 'queue', name: 'delete', value: hit.map((s) => s.nzoId).join(',') });
      this.counters.removed += hit.length;
      this.cache = undefined;
      return hit.length;
    } catch {
      this.counters.errors++;
      return 0;
    }
  }
}

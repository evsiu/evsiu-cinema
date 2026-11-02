// Degraded-file detection. AltMount's damage_policy "tolerant" IMPORTS a release whose Usenet articles are partly missing
// ("File degraded: missing segments are within padding caps, skipping repair total_missing=63 longest_run=4"): the missing
// segments are read back as zeros, so every read SUCCEEDS and the healer's probe says "healthy" while the Matroska stream has
// holes (EBML errors, missing reference pictures) and the player stalls / flickers. Only AltMount knows which files those are.
//
// The detector is pluggable (DegradedDetector). The one that ships asks AltMount's REST API, when configured:
//   ALTMOUNT_URL       http://altmount:8080       (its HTTP port; the API prefix is /api unless AltMount's api.prefix was changed)
//   ALTMOUNT_API_KEY   the API key (AltMount: Settings → System / api key; or `api.key_override` in config.yaml)
// Unset → the detector is disabled and the healer behaves exactly as before.
//
// What is read (from AltMount's source, internal/api — see the assumptions in the report / README):
//   GET {url}/api/health?status=degraded&limit=500&offset=…
//   → { data: HealthItem[], meta: { count, limit, offset, total } }   (a bare array is accepted too)
//   HealthItem: { id, file_path, library_path?, status, last_error?, error_details?, metadata?, … }
// The number of missing segments is not a field of its own: it is parsed from `error_details` / `last_error` / `metadata`
// ("total_missing=63", "63 missing segments", {"missing_segments":63}). When the status is degraded and no number can be
// read, the file still counts (missing: null) — "any missing at all" is enough.
import { readlink } from 'node:fs/promises';
import type { LibFile } from './healer';

export interface DegradedHit {
  /** the library file the hit belongs to */
  path: string;
  /** missing Usenet segments; null = AltMount says degraded but not how many */
  missing: number | null;
  /** AltMount's own words (trimmed) */
  detail?: string;
}

export interface DegradedDetector {
  readonly name: string;
  readonly enabled: boolean;
  /** which of these library files AltMount imported as degraded (never throws: an unreachable AltMount is "none known") */
  degraded(files: LibFile[]): Promise<DegradedHit[]>;
}

export interface AltMountConfig {
  url: string;
  apiKey: string;
  /** health statuses that mean "imported with holes" (ALTMOUNT_DEGRADED_STATUSES, default "degraded") */
  statuses: string[];
  /** 'header' (X-API-Key + Authorization: Bearer; default) or 'query' (?apikey=) */
  auth: 'header' | 'query';
  /** ignore files with fewer missing segments than this when the count is known (ALTMOUNT_DEGRADED_MIN_MISSING, default 1) */
  minMissing: number;
  timeoutMs: number;
  pageSize: number;
  maxPages: number;
  /** AltMount's path prefix → the BFF/arr's (ALTMOUNT_PATH_MAP="/mnt/altmount=/mnt/remote", comma separated) */
  pathMap: [string, string][];
}

export function altMountConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AltMountConfig | null {
  const url = (env.ALTMOUNT_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = (env.ALTMOUNT_API_KEY ?? '').trim();
  if (!url || !apiKey || (env.ALTMOUNT_DEGRADED ?? 'on').toLowerCase() === 'off') return null;
  return {
    url,
    apiKey,
    statuses: (env.ALTMOUNT_DEGRADED_STATUSES ?? 'degraded').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    auth: (env.ALTMOUNT_API_AUTH ?? 'header').toLowerCase() === 'query' ? 'query' : 'header',
    minMissing: Math.max(1, Number(env.ALTMOUNT_DEGRADED_MIN_MISSING ?? 1) || 1),
    timeoutMs: Number(env.ALTMOUNT_TIMEOUT_SEC ?? 15) * 1000,
    pageSize: 500,
    maxPages: 10,
    pathMap: (env.ALTMOUNT_PATH_MAP ?? '').split(',').map((p) => p.split('=').map((x) => x.trim()) as [string, string]).filter((p) => p.length === 2 && p[0] && p[1]),
  };
}

export interface HealthRecord {
  id?: number;
  file_path?: string;
  library_path?: string | null;
  status?: string;
  last_error?: string | null;
  error_details?: string | null;
  metadata?: string | null;
}

/** "total_missing=63", "63 missing segments", "missing_segments":63, "missing segments: 63" → 63 */
export function parseMissing(...texts: (string | null | undefined)[]): number | null {
  for (const t of texts) {
    if (!t) continue;
    const m =
      /total_missing["'\s:=]+(\d+)/i.exec(t) ??
      /missing[_ ]segments?["'\s:=]+(\d+)/i.exec(t) ??
      /(\d+)\s+(?:segments?\s+)?missing/i.exec(t) ??
      /(\d+)\s+missing\s+segments?/i.exec(t);
    if (m) return Number(m[1]);
  }
  return null;
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
const segs = (p: string): string[] => norm(p).split('/').filter(Boolean);

/**
 * Does an AltMount health record describe this library file? The library file is (usually) a symlink into AltMount's mount, so
 * paths differ by prefix; they are compared by their tails: the whole record path must be a suffix of the library path or of
 * the symlink target, or — when AltMount only knows a short path — the file name plus its parent folder must agree.
 */
export function recordMatches(rec: HealthRecord, libPath: string, target?: string | null): boolean {
  const cands = [rec.library_path, rec.file_path].filter((x): x is string => !!x);
  const mine = [libPath, target].filter((x): x is string => !!x).map((x) => segs(x));
  for (const c of cands) {
    const cs = segs(c);
    if (!cs.length) continue;
    for (const ms of mine) {
      if (cs.length >= 2 && ms.length >= cs.length && cs.every((s, i) => s === ms[ms.length - cs.length + i])) return true;
      if (cs.length >= 2 && ms.length >= 2 && cs[cs.length - 1] === ms[ms.length - 1] && cs[cs.length - 2] === ms[ms.length - 2]) return true;
    }
  }
  return false;
}

export class AltMountDetector implements DegradedDetector {
  readonly name = 'altmount';
  /** the last list (30 s): a sweep and a kick right after each other cost one request */
  private cache: { at: number; recs: HealthRecord[] } | null = null;

  constructor(
    private cfg: AltMountConfig | null,
    private fetchImpl: typeof fetch = fetch,
    private now: () => number = Date.now,
    private link: (p: string) => Promise<string | null> = (p) => readlink(p).catch(() => null),
    private log?: (msg: string, detail?: Record<string, unknown>) => void,
  ) {}

  get enabled(): boolean {
    return !!this.cfg;
  }

  /** every record AltMount lists with a degraded status. The server-side status filter is applied again here: a filter it ignores must not condemn healthy files. */
  async records(): Promise<HealthRecord[]> {
    if (!this.cfg) return [];
    if (this.cache && this.now() - this.cache.at < 30_000) return this.cache.recs;
    const want = new Set(this.cfg.statuses);
    const out: HealthRecord[] = [];
    for (const status of want) {
      // one query per status (the API filters on one)
      for (let i = 0; i < this.cfg.maxPages; i++) {
        const off = i * this.cfg.pageSize;
        const { recs, total } = await this.pageFor(status, off);
        for (const x of recs) if (want.has(String(x.status ?? '').toLowerCase())) out.push(x);
        if (recs.length < this.cfg.pageSize || (total !== undefined && off + recs.length >= total)) break;
      }
    }
    this.cache = { at: this.now(), recs: out };
    return out;
  }

  private async pageFor(status: string, offset: number): Promise<{ recs: HealthRecord[]; total?: number }> {
    const c = this.cfg!;
    const qs = new URLSearchParams({ status, limit: String(c.pageSize), offset: String(offset), sort_by: 'created_at', sort_order: 'desc' });
    const headers: Record<string, string> = { accept: 'application/json' };
    if (c.auth === 'query') qs.set('apikey', c.apiKey);
    else {
      headers['X-API-Key'] = c.apiKey;
      headers.Authorization = `Bearer ${c.apiKey}`;
    }
    const r = await this.fetchImpl(`${c.url}/api/health?${qs}`, { headers, signal: AbortSignal.timeout(c.timeoutMs) });
    if (!r.ok) throw new Error(`GET /api/health → HTTP ${r.status}`);
    const j = (await r.json()) as { data?: HealthRecord[]; meta?: { total?: number } } | HealthRecord[];
    return Array.isArray(j) ? { recs: j } : { recs: j.data ?? [], total: j.meta?.total };
  }

  async degraded(files: LibFile[]): Promise<DegradedHit[]> {
    if (!this.cfg || !files.length) return [];
    let recs: HealthRecord[];
    try {
      recs = await this.records();
    } catch (e) {
      this.log?.('degraded: AltMount API unreachable — nothing flagged', { error: String(e) });
      return [];
    }
    if (!recs.length) return [];
    const hits: DegradedHit[] = [];
    for (const f of files) {
      let mapped = f.path;
      for (const [from, to] of this.cfg.pathMap) if (mapped.startsWith(from)) mapped = to + mapped.slice(from.length);
      // cheap pre-filter: only look at the link target when some record shares the file name
      const base = segs(f.path).pop();
      const cand = recs.filter((r) => [r.file_path, r.library_path].some((x) => x && segs(x).pop() === base));
      if (!cand.length) continue;
      const target = await this.link(f.path);
      const rec = cand.find((r) => recordMatches(r, mapped, target));
      if (!rec) continue;
      const missing = parseMissing(rec.error_details, rec.last_error, rec.metadata);
      if (missing !== null && missing < this.cfg.minMissing) continue;
      hits.push({ path: f.path, missing, detail: (rec.error_details ?? rec.last_error ?? '').slice(0, 200) || undefined });
    }
    return hits;
  }
}

/** the `degraded:<n> missing` audit reason */
export const degradedReason = (h: Pick<DegradedHit, 'missing'>): string => `degraded:${h.missing ?? '?'} missing`;

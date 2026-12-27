// Pre-grab NNTP triage (docs/notes/prepare-pipeline-phase2-2026-11-05.md, item 1).
//
// Before a release is handed to the arr (and from there to AltMount, which learns about a dead one only by failing for 3-8 s, after which
// Sonarr waits out a 5 s debounce and starts a complete new search), the BFF asks the usenet provider itself whether the release is there:
//   1. take the top N candidates of the interactive search that are not known dead (verdict cache first),
//   2. per candidate: fetch the NZB once, read the message-ids of the MAIN files, sample the main video along its whole length (first 3,
//      last 2, one per stretch between: 24 in all), 3 per other file, a RAR / split / obfuscated set across every volume; at most 64 ids in
//      all. STAT them pipelined on a persistent pool,
//   3. verdict: dead   a sampled article of the main video is missing (430 / 423), the NZB declares a gap (subject "1/470", 469 segments listed),
//                      or an executable payload (archive-only releases are sampled across every volume: AltMount 0.4 imports RAR sets)
//               healthy every sampled article answered
//               unknown NZB unobtainable, budget refused, provider trouble, timeout. Errors are NEVER counted as missing (nntp.ts rule).
//   4. first healthy in rank order wins (a better-ranked candidate still running is waited for at most GRACE ms), the others stay cached.
// Verdicts are kept (healthy 6 h, dead 24 h, unknown 10 min; healthy + dead persisted) so a sibling request, resolve-ahead and the
// first-fault replacement never repeat the work. Everything fails OPEN: no NNTP config, provider down, budget spent, any error = the caller
// behaves exactly as before triage existed. RELEASE_TRIAGE=off|dry|on (default on when NNTP_HOST is set).
import { createHash } from 'node:crypto';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';
import type { ArticleSource } from '../usenet/nntp';
import { EXEC_RX, parseNzb, type Nzb, type NzbFile } from '../usenet/nzb';
import { fetchText, type ProwlarrEndpoint } from '../usenet/nzb-source';
import { firstArchiveVolume, firstVolumeSignature, rarSetRename, renameInNzbXml } from '../usenet/rar-set';
import { decodeYenc } from '../usenet/yenc';
import { envNumber, envOff } from '../envparse';
import type { AuditSink } from '../state';

export type TriageVerdict = 'healthy' | 'dead' | 'unknown';
export type TriageMode = 'off' | 'dry' | 'on';

export interface TriageConfig {
  mode: TriageMode;
  /** candidates checked in parallel per batch */
  topN: number;
  /** batches before giving up on the search result (3 x 3 = the first 9 candidates) */
  batches: number;
  /** wall cap for one candidate (NZB fetch + STAT) */
  perCandidateMs: number;
  /** how long a better-ranked candidate that is still running is waited for once a lower-ranked one is healthy */
  graceMs: number;
  /** a check still running after this long stops holding its window slot, so the next candidate starts (TRIAGE_SLOW_MS, 2500; 0 = never) */
  slowMs?: number;
  ttlHealthyMs: number;
  ttlDeadMs: number;
  ttlUnknownMs: number;
  maxIdsPerRelease: number;
  maxCache: number;
  /** TRIAGE_REJECT_ARCHIVES=on: an archive-only release (rar / 7z / zip) is dead for triage (the AltMount 0.3 behaviour); default off */
  rejectArchives: boolean;
  /** when every candidate looked at is dead (a takedown), how many more are checked, newest upload first (0 = off) */
  deepMax: number;
  /** candidates checked in parallel per batch during that deep scan */
  deepTopN: number;
  /**
   * an indexer that refuses an NZB download (HTTP 429 / 403: its download cap) is parked this long (TRIAGE_REFUSED_PARK_MIN, 30): its copies
   * are not fetched and never become the unchecked fallback, because the arr's own grab of them fails the same way (12 Dec 2026)
   */
  refusedParkMs?: number;
}


export function triageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TriageConfig {
  const m = (env.RELEASE_TRIAGE ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : m === 'dry' ? 'dry' : 'on',
    topN: Math.max(1, Math.min(8, Math.floor(envNumber(env.TRIAGE_TOP_N, 3)))),
    batches: Math.max(1, Math.min(5, Math.floor(envNumber(env.TRIAGE_BATCHES, 3)))),
    perCandidateMs: Math.max(500, envNumber(env.TRIAGE_CANDIDATE_MS, 8000)),
    graceMs: Math.max(0, envNumber(env.TRIAGE_GRACE_MS, 400)),
    slowMs: Math.max(0, envNumber(env.TRIAGE_SLOW_MS, 2500)),
    ttlHealthyMs: envNumber(env.TRIAGE_TTL_HEALTHY_H, 6) * 3_600_000,
    ttlDeadMs: envNumber(env.TRIAGE_TTL_DEAD_H, 24) * 3_600_000,
    ttlUnknownMs: envNumber(env.TRIAGE_TTL_UNKNOWN_MIN, 10) * 60_000,
    maxIdsPerRelease: Math.max(8, Math.min(128, Math.floor(envNumber(env.TRIAGE_MAX_IDS, 64)))),
    maxCache: 1000,
    // AltMount 0.4 imports RAR / 7z sets (internal/importer/archive): an archive-only release is checked like any other (10 Dec 2026)
    rejectArchives: (env.TRIAGE_REJECT_ARCHIVES ?? 'off').toLowerCase() === 'on',
    // Dune: Part Two (10 Dec 2026): 60 of 61 copies DMCA'd; the top 9 were all dead and the scan stopped there
    deepMax: Math.max(0, Math.min(60, Math.floor(envNumber(env.TRIAGE_DEEP_MAX, 30)))),
    deepTopN: Math.max(1, Math.min(10, Math.floor(envNumber(env.TRIAGE_DEEP_TOP_N, 6)))),
    refusedParkMs: Math.max(0, envNumber(env.TRIAGE_REFUSED_PARK_MIN, 30)) * 60_000,
  };
}

// ---------------------------------------------------------------- identity

/** a release's identity: the arr's guid when it has one, else title + size. Stable across searches, never contains a URL or key */
export function triageSig(r: { guid?: string; title?: string | null; size?: number }): string {
  const base = r.guid ? `g|${r.guid}` : `t|${(r.title ?? '').trim().toLowerCase()}|${r.size ?? 0}`;
  return createHash('sha1').update(base).digest('hex').slice(0, 20);
}

/** the vertical resolution a release name announces (2160p / 4K / UHD = 2160), 0 when it names none */
export function titleRes(title: string): number {
  const t = title.toLowerCase();
  const m = /(?:^|[^a-z0-9])(4320|2160|1080|720|576|480)[pi](?:[^a-z0-9]|$)/.exec(t);
  if (m) return Number(m[1]);
  if (/(?:^|[^a-z0-9])(?:4k|uhd)(?:[^a-z0-9]|$)/.test(t)) return 2160;
  return 0;
}

export interface TriageCandidate {
  sig: string;
  guid: string;
  indexerId: number;
  title: string;
  size?: number;
  /** where the NZB comes from (carries the indexer key: memory only, never logged or persisted) */
  downloadUrl?: string;
  /** the arr's own rank (0 = first) */
  rank: number;
  /** 'arr': it sits in the arr's interactive-search cache (POST /release {guid, indexerId}, ~25 min); 'prowlarr': found outside the arr (hedged search, ladder), enters through POST /release/push */
  source?: 'arr' | 'prowlarr';
  publishDate?: string;
  group?: string;
  indexer?: string;
  /** anime with Japanese + English audio, ahead only of copies it equals: its check is waited for (perCandidateMs bounds it), not just graceMs */
  bothAudio?: boolean;
  /** packed for another country's viewers (release-market.ts): never taken while a better-ranked copy of ours is still being checked */
  elsewhere?: boolean;
  /** the last resort: a copy the arr refuses for its quality alone is taken all the same (open-profile.ts) */
  anyQuality?: boolean;
  /** a film's theatrical copy put ahead of another version it equals: waited for the same way */
  theatrical?: boolean;
  /** the NZB document itself, when it is stored here (local-nzb.ts): no indexer fetch, no indexer budget */
  xml?: string;
}

export interface TriageResult {
  sig: string;
  verdict: TriageVerdict;
  reason: string;
  ms: number;
  cached: boolean;
  sampled: number;
  missing: number;
  errors: number;
  /** the indexer refused to hand out this NZB (429 / 403) or is parked for doing so: an arr grab of it would fail too */
  refused?: boolean;
  /** the NZB's misnamed first RAR volume was renamed (rar-set.ts): "from -> to" */
  renamed?: string;
}

/** an NZB fetch error that means "this indexer will not give you NZBs right now", not a passing fault */
export function isDownloadRefusal(message: string): boolean {
  return /\bHTTP (429|403)\b|too many requests/i.test(message);
}

/** the keys an indexer is known by on a candidate: its name (the "(Prowlarr)" suffix dropped) and the host + Prowlarr indexer id of its link */
export function indexerKeys(c: { indexer?: string; downloadUrl?: string }): string[] {
  const keys: string[] = [];
  const name = (c.indexer ?? '').replace(/\s*\(prowlarr\)\s*$/i, '').trim().toLowerCase();
  if (name) keys.push(`n:${name}`);
  if (c.downloadUrl) {
    try {
      const u = new URL(c.downloadUrl);
      const px = /^\/(\d+)\/download/.exec(u.pathname);
      keys.push(`u:${u.host.toLowerCase()}${px ? `/${px[1]}` : ''}`);
    } catch { /* not a URL: the name alone */ }
  }
  return keys;
}

// ---------------------------------------------------------------- sampling (pure)

// '.001'-style split volumes count too: the blocklist prober (nntp-prober.ts) already calls such a set an archive, triage did not, so the
// set was judged on 7 articles of its biggest volume (11 Dec 2026: a Clayface set passed triage while 2160 of its 27677 segments were gone)
const ARCHIVE_RX = /\.(rar|r\d{2,3}|part\d+\.rar|7z(\.\d+)?|zip|z\d{2}|\d{3})$/i;
/** articles sampled from a plain video's main file: first 3, last 2, the rest one per stretch of the middle */
export const PRIMARY_SAMPLE = 24;
const VIDEO_RX = /\.(mkv|mp4|avi|ts|m4v|mov|wmv|mpe?g|m2ts)$/i;

/** segments the NZB subject says the file has ("(1/470)") */
export function declaredParts(subject: string): number | undefined {
  const m = /\(\s*\d+\s*\/\s*(\d+)\s*\)\s*$/.exec(subject.trim()) ?? /yEnc\s*\(\s*\d+\s*\/\s*(\d+)\s*\)/i.exec(subject);
  return m ? Number(m[1]) : undefined;
}

/** byte size a subject announces ("yEnc  805596548 (1/225)"), the decoded file size */
export function subjectBytes(subject: string): number | undefined {
  const m = /yEnc\s+(\d{5,})\s*\(\s*\d+\s*\/\s*\d+\s*\)/i.exec(subject);
  return m ? Number(m[1]) : undefined;
}

/**
 * The "(1/N)" count in a subject is only a claim. Some re-posters write a random N on every volume
 * (live 10 Dec: Wonka TRiToN remux, every RAR volume 137 x 768,000 bytes but declared 141-166, all
 * 60 STAT-sampled articles present). The listing counts as whole when its bytes reach the size the
 * subject announces, or when another volume of the same set lists exactly the same count and bytes
 * (a RAR set's volumes are cut to one size, so a matching sibling is a complete volume, not a hole).
 * A real truncation still fails: STAT sampling of the listed articles and the importer decide then.
 */
export function listedLooksWhole(f: NzbFile, siblings: NzbFile[]): boolean {
  const announced = subjectBytes(f.subject);
  if (announced !== undefined && f.bytes >= announced) return true;
  return siblings.some((o) => o !== f && !o.par2 && o.segments.length === f.segments.length && o.bytes === f.bytes && o.bytes > 0);
}

export interface Sample {
  ids: string[];
  /** the main video file the verdict is about (largest main file) */
  primary: NzbFile | undefined;
  /** ids belonging to the primary file */
  primaryIds: Set<string>;
  /** set when the NZB alone proves the release broken or unusable */
  preVerdict?: { verdict: 'dead'; reason: string };
  /** a RAR / 7z set: the sample spans every volume and each sampled article decides */
  archiveSet?: boolean;
  /** RAR volumes numbered with mixed widths: complete on the provider maybe, but AltMount may chain them out of order (why, when set) */
  scrambledRar?: string;
}

/** the main video: first 3, last 2 and one per stretch between (PRIMARY_SAMPLE in all); other main files 3 each; 64 ids at most over all files */
export function sampleNzb(nzb: Nzb, o: { maxIds?: number; rand?: () => number; rejectArchives?: boolean } = {}): Sample {
  const rand = o.rand ?? Math.random;
  const maxIds = o.maxIds ?? 64;
  let main = nzb.files.filter((f) => f.main);
  if (!main.length) main = nzb.files.filter((f) => !f.par2);
  const none = (preVerdict?: Sample['preVerdict']): Sample => ({ ids: [], primary: undefined, primaryIds: new Set(), ...(preVerdict ? { preVerdict } : {}) });
  if (!main.length) return none();
  const exe = main.find((f) => EXEC_RX.test(f.name));
  if (exe) return none({ verdict: 'dead', reason: `executable payload (${exe.name})` });
  const videos = main.filter((f) => VIDEO_RX.test(f.name));
  if (!videos.length && (o.rejectArchives ?? false) && main.some((f) => ARCHIVE_RX.test(f.name))) return none({ verdict: 'dead', reason: 'archive-only release (rar/7z/zip): not importable as plain video' });
  // RAR volumes renamed with mixed number widths (part01..part09 next to part010..part090): sorted by name the chain is scrambled, and
  // AltMount's import saw only part of the set (12 Dec 2026, A Silent Voice VietHD-Obfuscated: "segments cover only 8337087009 of 9389245849
  // bytes", every sampled article present). The same numbering is common on NZBgeek (12 Dec: every Shoplifters copy, part01..09 + part010..),
  // and not every such set fails, so it is never called dead from the listing alone (that told the person "taken down" for a film with
  // complete copies): its articles are still checked, and a complete one is only a last resort after every cleanly numbered copy
  const widths = new Set(main.map((f) => /\.part(\d+)\.rar$/i.exec(f.name)?.[1]?.length).filter((n): n is number => n !== undefined));
  const scrambled = !videos.length && widths.size > 1 ? `RAR volumes numbered with mixed widths (${[...widths].sort().map((n) => `part${'0'.repeat(n)}`).join(' + ')}): may not import in order` : undefined;
  const pool = videos.length ? videos : main;
  const primary = [...pool].sort((a, b) => b.bytes - a.bytes)[0]!;
  // a declared gap: the subject says N parts, fewer are listed (or the numbering has a hole). par2 cannot repair what AltMount streams
  const declared = declaredParts(primary.subject);
  const nums = primary.segments.map((s) => s.number);
  const contiguous = nums.every((n, i) => n === (nums[0] ?? 1) + i);
  if ((declared !== undefined && declared > primary.segments.length && !listedLooksWhole(primary, main)) || !contiguous) {
    return { ...none({ verdict: 'dead', reason: `gap: ${declared ?? '?'} parts declared, ${primary.segments.length} listed${contiguous ? '' : ' (numbering has a hole)'}` }), primary };
  }
  const pick = (f: NzbFile, per: number): string[] => {
    const n = f.segments.length;
    if (n <= per) return f.segments.map((s) => s.id);
    const idx = new Set<number>();
    for (let i = 0; i < Math.min(3, per - 1); i++) idx.add(i);
    for (let i = 1; i <= 2 && idx.size < per; i++) idx.add(n - i);
    // the middle is cut into equal stretches and one article is taken at random inside each: a missing block longer than one stretch is
    // always hit (purely random picks could all land beside it). A collision steps on to the next free slot so the sample reaches `per`
    const lo = Math.min(3, n - 1);
    const hi = Math.max(lo + 1, n - 2);
    const left = per - idx.size;
    for (let k = 0; k < left; k++) {
      const a = lo + Math.floor(((hi - lo) * k) / left);
      const b = Math.max(a + 1, lo + Math.floor(((hi - lo) * (k + 1)) / left));
      let i = Math.min(n - 1, a + Math.floor(rand() * (b - a)));
      for (let g = 0; g < n && idx.has(i); g++) i = i + 1 >= n ? 0 : i + 1;
      idx.add(i);
    }
    return [...idx].sort((a, b) => a - b).map((i) => f.segments[i]!.id);
  };
  // a RAR / 7z / split set (AltMount 0.4 imports these): one missing article in ANY volume dooms the whole set there, so every volume's
  // sample decides. The id cap is spread over the volumes (the first article of each, then random ones), the big ones first. Several main
  // files and no video among them is treated the same way: a set with obfuscated names, which AltMount unpacks like any other
  if (!videos.length && (main.some((f) => ARCHIVE_RX.test(f.name)) || main.length > 1)) {
    const vols = main.filter((f) => ARCHIVE_RX.test(f.name) || !/\.(nfo|sfv|txt|jpe?g|png|srt|sub|idx)$/i.test(f.name));
    const ids: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | undefined) => { if (id && !seen.has(id) && ids.length < maxIds) { seen.add(id); ids.push(id); } };
    const step = Math.max(1, Math.ceil(vols.length / maxIds));
    for (let i = 0; i < vols.length; i += step) add(vols[i]!.segments[0]?.id);
    for (let guard = 0; ids.length < maxIds && guard < maxIds * 4; guard++) {
      const f = vols[Math.floor(rand() * vols.length)]!;
      add(f.segments[Math.floor(rand() * f.segments.length)]?.id);
    }
    return { ids, primary, primaryIds: new Set(ids), archiveSet: true, ...(scrambled ? { scrambledRar: scrambled } : {}) };
  }
  const others = main.filter((f) => f !== primary);
  const primaryIds = pick(primary, Math.min(PRIMARY_SAMPLE, maxIds));
  const ids = [...primaryIds];
  // other main files (a sample clip, a second part) only get a small look and never decide the verdict; the id cap bounds a season pack
  for (const f of others) {
    if (ids.length >= maxIds) break;
    ids.push(...pick(f, 3).slice(0, maxIds - ids.length));
  }
  return { ids, primary, primaryIds: new Set(primaryIds) };
}

// ---------------------------------------------------------------- verdict cache

export interface VerdictRow {
  verdict: TriageVerdict;
  reason: string;
  at: number;
}
export interface VerdictStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  remove?(key: string): void;
}

export class VerdictCache {
  private rows = new Map<string, VerdictRow>();
  constructor(private cfg: Pick<TriageConfig, 'ttlHealthyMs' | 'ttlDeadMs' | 'ttlUnknownMs' | 'maxCache'>, private store?: VerdictStore, private now: () => number = Date.now) {
    try {
      for (const r of store?.load() ?? []) {
        const v = JSON.parse(r.value) as VerdictRow;
        // 12 Dec 2026: the listing-only "mixed widths = dead" rule was wrong (every Shoplifters copy, reported "taken down"); its verdicts go
        if (v?.verdict === 'dead' && /^RAR volumes numbered with mixed widths/.test(v.reason ?? '')) { store?.remove?.(r.key); continue; }
        if (v?.verdict && this.fresh(v)) this.rows.set(r.key, v);
      }
    } catch { /* a damaged row is forgotten */ }
  }

  private ttl(v: TriageVerdict): number {
    return v === 'healthy' ? this.cfg.ttlHealthyMs : v === 'dead' ? this.cfg.ttlDeadMs : this.cfg.ttlUnknownMs;
  }
  private fresh(r: VerdictRow): boolean {
    return this.now() - r.at <= this.ttl(r.verdict);
  }

  get(sig: string): VerdictRow | undefined {
    const r = this.rows.get(sig);
    if (!r) return undefined;
    if (!this.fresh(r)) {
      this.rows.delete(sig);
      this.store?.remove?.(sig);
      return undefined;
    }
    return r;
  }

  set(sig: string, verdict: TriageVerdict, reason: string): void {
    const row: VerdictRow = { verdict, reason: reason.slice(0, 160), at: this.now() };
    this.rows.set(sig, row);
    if (this.rows.size > this.cfg.maxCache) {
      const oldest = [...this.rows.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) { this.rows.delete(oldest[0]); this.store?.remove?.(oldest[0]); }
    }
    // unknown is a 10 minute shrug: not worth a database row
    if (verdict !== 'unknown') try { this.store?.save(sig, JSON.stringify(row), row.at); } catch { /* best effort */ }
  }

  /** a release that failed later (AltMount, a fault after Ready): it is dead now whatever the sample said */
  markDead(sig: string, reason: string): void {
    this.set(sig, 'dead', reason);
  }

  counts(): { healthy: number; dead: number; unknown: number } {
    const c = { healthy: 0, dead: 0, unknown: 0 };
    for (const [k, r] of this.rows) if (this.fresh(r)) c[r.verdict]++; else this.rows.delete(k);
    return c;
  }
}

// ---------------------------------------------------------------- the candidate book (what resolve-ahead and the fast replacement reuse)

export interface BookEntry extends TriageCandidate {
  /** the arr instance that holds the interactive-search cache entry (guid grabs work ~25 min) */
  searchedAt: number;
}
interface BookItem {
  at: number;
  entries: BookEntry[];
}

/** per item: the ranked candidates of the last search, in memory only (they carry download URLs with keys); verdicts live in the cache */
export class CandidateBook {
  private m = new Map<string, BookItem>();
  constructor(private ttlMs = 6 * 3_600_000, private max = 300, private now: () => number = Date.now) {}

  put(itemKey: string, cands: TriageCandidate[]): void {
    const at = this.now();
    this.m.set(itemKey, { at, entries: cands.map((c) => ({ ...c, searchedAt: at })) });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }

  get(itemKey: string): BookEntry[] {
    const it = this.m.get(itemKey);
    if (!it) return [];
    if (this.now() - it.at > this.ttlMs) {
      this.m.delete(itemKey);
      return [];
    }
    return it.entries;
  }

  get size(): number {
    return this.m.size;
  }
}

// ---------------------------------------------------------------- the triage

export interface TriageDeps {
  /** the NNTP client (a dedicated pool: short command timeouts, so a hung provider cannot hold the prober's connections) */
  src: ArticleSource;
  fetchImpl?: typeof fetch;
  prowlarr?: ProwlarrEndpoint;
  budget?: SharedIndexerBudget;
  store?: VerdictStore;
  now?: () => number;
  rand?: () => number;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  /** NZBs this BFF decodes itself (spotnet.ts): read from Usenet, no indexer budget, never "refused" */
  spot?: { owns(url: string | undefined): boolean; nzbOfUrl(url: string): Promise<string | null> };
}

export interface SelectResult {
  /** the best healthy candidate by rank */
  pick?: TriageCandidate;
  /** nothing healthy but something unknown (provider trouble, timeouts): the best-ranked one, to be grabbed as before triage existed */
  fallback?: TriageCandidate;
  results: Map<string, TriageResult>;
  triaged: number;
  deadCount: number;
  unknownCount: number;
  ms: number;
  /** all candidates looked at were dead */
  allDead: boolean;
  /** set when the deep scan ran (release-prefilter.ts chooseAndGrab) */
  deep?: { scanned: number; dead: number };
}

export class ReleaseTriage {
  readonly cache: VerdictCache;
  readonly book: CandidateBook;
  counters = { selects: 0, candidates: 0, cacheHits: 0, healthy: 0, dead: 0, unknown: 0, nzbFetches: 0, stats: 0, budgetDenied: 0, providerDown: 0, rarRenamed: 0, sigChecks: 0, sigBad: 0 };
  private now: () => number;
  private inflight = new Map<string, Promise<TriageResult>>();
  private provider: { at: number; ok: boolean } | null = null;
  /** recent select durations, for the admin summary */
  readonly durations: number[] = [];
  /**
   * NZBs this triage just downloaded, kept a few minutes so the grab can hand the very same document to the arr from here (local-nzb.ts
   * /api/hooks/nzb-fresh) instead of the arr downloading it from the indexer again: 3-10 s per grab (10 Dec: Godzilla Minus One 10.1 s).
   */
  private nzbs = new Map<string, { xml: string; at: number }>();
  /** indexer key -> parked until (it refused an NZB download): see TriageConfig.refusedParkMs */
  private refusedUntil = new Map<string, number>();

  /** this candidate's indexer is parked for refusing NZB downloads */
  refuses(c: { indexer?: string; downloadUrl?: string; xml?: string }): boolean {
    if (c.xml || this.d.spot?.owns(c.downloadUrl)) return false;
    const t = this.now();
    return indexerKeys(c).some((k) => (this.refusedUntil.get(k) ?? 0) > t);
  }

  private parkRefusing(c: TriageCandidate, why: string): void {
    const ms = this.cfg.refusedParkMs ?? 30 * 60_000;
    if (ms <= 0) return;
    const keys = indexerKeys(c);
    const fresh = keys.some((k) => (this.refusedUntil.get(k) ?? 0) <= this.now());
    for (const k of keys) this.refusedUntil.set(k, this.now() + ms);
    if (fresh) this.audit('release.triage.indexer-refuses', c.indexer ?? '', false, { why: why.slice(0, 80), parkedMin: Math.round(ms / 60_000) });
  }
  /**
   * Copies checked healthy, per title (shelf key `movie:<tmdb>` / `tv:<tmdb>:<s>:<e>`), with the NZB itself when it was downloaded, kept as
   * long as a healthy verdict lives (TRIAGE_TTL_HEALTHY_H). A later Play for the same title gets them back as candidates even when the arr's
   * own search can't see them (14 Dec 2026, Clayface: Usenet-Crawler's live XEBEC 2160p was checked healthy at 05:00, Radarr had that
   * indexer disabled, so Play at 05:16 only saw NZBgeek's taken-down copies and grabbed 4 dead ones). With the NZB held here the grab hands
   * it over locally, so an indexer that is refusing downloads right now doesn't matter.
   */
  private shelf = new Map<string, Map<string, { c: TriageCandidate; at: number }>>();
  private static readonly SHELF_KEYS = 300;
  private static readonly SHELF_PER_KEY = 8;
  private static readonly SHELF_XML_BYTES = 64 * 1024 * 1024;

  /** remember a copy checked healthy for this title */
  shelve(key: string, c: TriageCandidate): void {
    if (!key) return;
    const xml = c.xml ?? this.freshNzb(c.sig);
    let m = this.shelf.get(key);
    if (!m) {
      m = new Map();
      this.shelf.set(key, m);
      if (this.shelf.size > ReleaseTriage.SHELF_KEYS) this.shelf.delete(this.shelf.keys().next().value as string);
    }
    m.delete(c.sig);
    m.set(c.sig, { c: { ...c, ...(xml ? { xml } : {}) }, at: this.now() });
    while (m.size > ReleaseTriage.SHELF_PER_KEY) m.delete(m.keys().next().value as string);
    // the held NZBs stay under a byte cap: the oldest entries give up their NZB first (the candidate itself stays)
    const all = [...this.shelf.values()].flatMap((x) => [...x.values()]).sort((a, b) => a.at - b.at);
    let bytes = all.reduce((n, e) => n + (e.c.xml?.length ?? 0), 0);
    for (const e of all) {
      if (bytes <= ReleaseTriage.SHELF_XML_BYTES) break;
      if (!e.c.xml) continue;
      bytes -= e.c.xml.length;
      delete e.c.xml;
    }
  }

  /** copies of this title checked healthy within the healthy TTL and not dead since, highest resolution first, newest check first */
  shelved(key: string): TriageCandidate[] {
    const m = this.shelf.get(key);
    if (!m) return [];
    const out: { c: TriageCandidate; at: number }[] = [];
    for (const [sig, e] of m) {
      if (this.now() - e.at > this.cfg.ttlHealthyMs || this.cache.get(sig)?.verdict === 'dead') { m.delete(sig); continue; }
      out.push(e);
    }
    return out.sort((a, b) => titleRes(b.c.title) - titleRes(a.c.title) || b.at - a.at).map((e) => e.c);
  }

  private static readonly NZB_KEEP_MS = 15 * 60_000;
  private static readonly NZB_KEEP_BYTES = 96 * 1024 * 1024;

  /** the NZB triage downloaded for this candidate in the last minutes, or undefined */
  freshNzb(sig: string): string | undefined {
    const e = this.nzbs.get(sig);
    if (!e) return undefined;
    if (this.now() - e.at > ReleaseTriage.NZB_KEEP_MS) { this.nzbs.delete(sig); return undefined; }
    return e.xml;
  }

  /**
   * Make sure the NZB of the copy about to be grabbed is held here, repaired (rar-set.ts), so the grab hands it over instead of the arr
   * fetching the raw one from the indexer. Triage reuses cached verdicts without downloading anything, so a copy checked earlier would
   * otherwise reach AltMount unrepaired (13 Dec 2026: The Terror's KaKa copy, "healthy" from a check made before the repair existed).
   * Costs the one NZB download the arr would have made itself. false = not held (no URL, indexer refusing, budget spent, fetch failed).
   */
  async holdForGrab(c: TriageCandidate): Promise<boolean> {
    if (this.freshNzb(c.sig) !== undefined) return true;
    if (c.xml) {
      try { this.keepNzb(c.sig, this.repairXml(c.xml).xml); return true; } catch { return false; }
    }
    if (!c.downloadUrl) return false;
    const spot = this.d.spot?.owns(c.downloadUrl) ? this.d.spot : undefined;
    if (!spot && this.refuses(c)) return false;
    const b = this.d.budget ?? sharedIndexerBudget();
    if (!spot && !b.take('user').ok) { this.counters.budgetDenied++; return false; }
    try {
      this.counters.nzbFetches++;
      const xml = spot ? await this.spotNzb(spot, c.downloadUrl) : await fetchText({ fetchImpl: this.d.fetchImpl ?? fetch, prowlarr: this.d.prowlarr }, c.downloadUrl, 15_000);
      const fixed = this.repairXml(xml);
      parseNzb(fixed.xml);
      this.keepNzb(c.sig, fixed.xml);
      if (fixed.renamed) this.audit('release.triage.rar-renamed', c.title.slice(0, 140), true, { renamed: fixed.renamed, at: 'grab' });
      return true;
    } catch (e) {
      const msg = String((e as Error).message);
      if (isDownloadRefusal(msg)) this.parkRefusing(c, msg);
      return false;
    }
  }

  private async spotNzb(spot: NonNullable<TriageDeps['spot']>, url: string): Promise<string> {
    const xml = await spot.nzbOfUrl(url);
    if (!xml) throw new Error('the listing or its NZB is gone');
    return xml;
  }

  /** the NZB with a misnamed first RAR volume renamed (rar-set.ts), or as it was */
  private repairXml(xml: string): { xml: string; renamed?: string } {
    const r = rarSetRename(parseNzb(xml));
    if (!r) return { xml };
    this.counters.rarRenamed++;
    return { xml: renameInNzbXml(xml, r), renamed: `${r.from} -> ${r.to}` };
  }

  private keepNzb(sig: string, xml: string): void {
    this.nzbs.delete(sig);
    this.nzbs.set(sig, { xml, at: this.now() });
    let bytes = 0;
    for (const v of this.nzbs.values()) bytes += v.xml.length;
    for (const [k, v] of this.nzbs) {
      if (bytes <= ReleaseTriage.NZB_KEEP_BYTES && this.now() - v.at <= ReleaseTriage.NZB_KEEP_MS) continue;
      if (k === sig) continue;
      this.nzbs.delete(k);
      bytes -= v.xml.length;
    }
  }

  constructor(readonly cfg: TriageConfig, private d: TriageDeps) {
    this.now = d.now ?? Date.now;
    this.cache = new VerdictCache(cfg, d.store, this.now);
    this.book = new CandidateBook(cfg.ttlHealthyMs, 300, this.now);
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off';
  }

  private audit(action: string, target: string, ok: boolean, detail: Record<string, unknown>): void {
    try { this.d.audit?.add({ actor: 'release-triage', actorName: 'Release triage', action, target, ok, detail }); } catch { /* best effort */ }
  }

  private async providerUp(): Promise<boolean> {
    if (!this.d.src.ping) return true;
    const t = this.now();
    if (this.provider && t - this.provider.at < (this.provider.ok ? 30_000 : 20_000)) return this.provider.ok;
    let ok = true;
    try { ok = (await this.d.src.ping()).ok; } catch { ok = false; }
    this.provider = { at: t, ok };
    if (!ok) this.counters.providerDown++;
    return ok;
  }

  /** a release is dead by later evidence (AltMount failed it, a file faulted after Ready) */
  markDead(sig: string, reason: string): void {
    this.cache.markDead(sig, reason);
  }

  /** the cached verdict of a candidate, if any */
  verdictOf(sig: string): VerdictRow | undefined {
    return this.cache.get(sig);
  }

  /** triage ONE candidate (cache first; concurrent callers share the work) */
  triageOne(c: TriageCandidate, budgetConsumer: 'user' | 'resolve' | 'canary' | 'heal' | 'gaps' = 'user'): Promise<TriageResult> {
    const hit = this.cache.get(c.sig);
    if (hit && hit.verdict !== 'unknown') {
      this.counters.cacheHits++;
      return Promise.resolve({ sig: c.sig, verdict: hit.verdict, reason: hit.reason, ms: 0, cached: true, sampled: 0, missing: 0, errors: 0 });
    }
    // an 'unknown' is never short-circuited: the next ask checks again (the verdict row only tells the admin summary what happened)
    const running = this.inflight.get(c.sig);
    if (running) return running;
    const p = this.run(c, budgetConsumer).finally(() => this.inflight.delete(c.sig));
    this.inflight.set(c.sig, p);
    return p;
  }

  private async run(c: TriageCandidate, consumer: 'user' | 'resolve' | 'canary' | 'heal' | 'gaps'): Promise<TriageResult> {
    const t0 = this.now();
    const out = (verdict: TriageVerdict, reason: string, extra: Partial<TriageResult> = {}): TriageResult => {
      this.counters[verdict]++;
      this.cache.set(c.sig, verdict, reason);
      return { sig: c.sig, verdict, reason, ms: this.now() - t0, cached: false, sampled: 0, missing: 0, errors: 0, ...extra };
    };
    let timer: NodeJS.Timeout | undefined;
    const cap = new Promise<TriageResult>((resolve) => {
      timer = setTimeout(() => resolve(out('unknown', `triage timed out after ${this.cfg.perCandidateMs} ms`)), this.cfg.perCandidateMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.inner(c, consumer, out, t0 + this.cfg.perCandidateMs - 250), cap]);
    } catch (e) {
      return out('unknown', `triage error: ${String((e as Error).message).slice(0, 100)}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async inner(c: TriageCandidate, consumer: 'user' | 'resolve' | 'canary' | 'heal' | 'gaps', out: (v: TriageVerdict, r: string, x?: Partial<TriageResult>) => TriageResult, capAt: number): Promise<TriageResult> {
    if (!c.downloadUrl && !c.xml) return out('unknown', 'no NZB download URL on this candidate');
    if (!(await this.providerUp())) return out('unknown', 'usenet provider unreachable: not triaged');
    let nzb: Nzb;
    let renamed: string | undefined;
    // a split RAR set whose first volume was posted under another name (rar-set.ts): renamed in the NZB the arr is handed, so AltMount
    // reads one whole archive instead of two broken ones
    const repair = (xml: string): string => {
      const f = this.repairXml(xml);
      if (f.renamed) renamed = f.renamed;
      return f.xml;
    };
    if (c.xml) {
      // stored here: no indexer asked, nothing taken from the indexer budget
      try {
        nzb = parseNzb(repair(c.xml));
      } catch (e) {
        return out('unknown', `stored NZB unreadable: ${String((e as Error).message).slice(0, 80)}`);
      }
    } else if (this.d.spot?.owns(c.downloadUrl)) {
      // a Spotnet listing (spotnet.ts): its NZB is read from Usenet here, no indexer asked
      try {
        const xml = repair(await this.spotNzb(this.d.spot, c.downloadUrl!));
        nzb = parseNzb(xml);
        this.keepNzb(c.sig, xml);
      } catch (e) {
        return out('unknown', `Spotnet NZB unreadable: ${String((e as Error).message).slice(0, 80)}`);
      }
    } else {
      if (this.refuses(c)) return out('unknown', 'indexer refuses NZB downloads right now (parked)', { refused: true });
      const b = this.d.budget ?? sharedIndexerBudget();
      if (!b.take(consumer).ok) {
        this.counters.budgetDenied++;
        return out('unknown', `indexer budget refused the NZB fetch (${consumer})`);
      }
      try {
        this.counters.nzbFetches++;
        const xml = repair(await fetchText({ fetchImpl: this.d.fetchImpl ?? fetch, prowlarr: this.d.prowlarr }, c.downloadUrl!, Math.min(this.cfg.perCandidateMs, 15_000)));
        nzb = parseNzb(xml);
        this.keepNzb(c.sig, xml);
      } catch (e) {
        const msg = String((e as Error).message);
        if (isDownloadRefusal(msg)) {
          this.parkRefusing(c, msg);
          return out('unknown', `NZB unobtainable: ${msg.slice(0, 80)}`, { refused: true });
        }
        return out('unknown', `NZB unobtainable: ${msg.slice(0, 80)}`);
      }
    }
    const sample = sampleNzb(nzb, { maxIds: this.cfg.maxIdsPerRelease, rand: this.d.rand, rejectArchives: this.cfg.rejectArchives });
    if (sample.preVerdict) return out('dead', sample.preVerdict.reason);
    if (!sample.ids.length) return out('unknown', 'NZB has no main-file articles');
    this.counters.stats += sample.ids.length;
    // one missing article of the main video settles it: stop there instead of waiting on ~0.7 s "missing" answers for the rest
    // the STAT deadline ends just before the candidate's cap, counted from the start (the NZB download already used part of it): what was
    // answered by then still decides, a missing article = dead, instead of the cap turning everything into "unknown" (10 Dec: 4-6 of 9 Wonka
    // copies came back "timed out after 4500 ms" and a dead one was grabbed blind)
    // an archive set's first volume must start with its archive's signature: every article can be present and the set still be junk
    // (13 Dec 2026, Burning playHD: part01.rar pointed at unrelated posts, AltMount "RAR signature not found"). One BODY, read beside the STATs
    const first = sample.archiveSet ? firstArchiveVolume(nzb) : undefined;
    const firstId = first?.segments[0]?.id;
    const sig = firstId && this.d.src.body
      ? this.d.src.body(firstId).then((b) => {
        if (b.state !== 'present' || !b.data) return undefined;
        const y = decodeYenc(b.data);
        if (!y.data.length) return undefined;
        this.counters.sigChecks++;
        return firstVolumeSignature(first!.name, y.data);
      }, () => undefined)
      : Promise.resolve(undefined);
    const res = await this.d.src.statMany(sample.ids, { deadline: Math.max(this.now() + 300, capAt), stopWhen: (r) => r.state === 'missing' && sample.primaryIds.has(r.id) });
    let missing = 0;
    let errors = 0;
    let primaryMissing = 0;
    for (const r of res) {
      if (r.state === 'error' && r.detail === 'stopped') continue; // not asked: the answer was already in
      if (r.state === 'missing') {
        missing++;
        if (sample.primaryIds.has(r.id)) primaryMissing++;
      } else if (r.state === 'error') errors++;
    }
    const extra = { sampled: res.length, missing, errors, ...(renamed ? { renamed } : {}) };
    if (primaryMissing > 0) return out('dead', `${primaryMissing}/${sample.primaryIds.size} sampled articles of the main video are missing`, extra);
    const sigLeft = Math.max(0, capAt - this.now());
    const sigVerdict = sigLeft > 0 ? await Promise.race([sig, new Promise<undefined>((r) => { const t = setTimeout(() => r(undefined), sigLeft); t.unref?.(); })]) : undefined;
    if (sigVerdict === 'bad') {
      this.counters.sigBad++;
      return out('dead', `first archive volume ${first!.name.slice(0, 80)} has no archive signature: damaged upload`, extra);
    }
    if (errors > 0) return out('unknown', `${errors}/${res.length} sampled articles could not be checked (provider trouble, not counted as missing)`, extra);
    // complete but numbered so AltMount may chain it wrong: not a pick, only a fallback (grabbed when no clean copy is alive; grab-follow
    // moves on if the import fails). Never "dead", so it never counts toward "taken down"
    if (sample.scrambledRar) return out('unknown', `${sample.scrambledRar}; all ${res.length} sampled articles present`, extra);
    return out('healthy', `all ${res.length} sampled articles present${missing ? ` (${missing} missing in a side file, ignored)` : ''}`, extra);
  }

  /**
   * Walk the ranked candidates in batches of topN. Within a batch every candidate is checked in parallel; the best-ranked healthy one wins
   * (a better-ranked one still running is waited for at most graceMs). Dead candidates are skipped without any network call.
   */
  async select(cands: TriageCandidate[], o: { itemKey?: string; consumer?: 'user' | 'resolve' | 'canary' | 'heal' | 'gaps'; maxBatches?: number; deep?: boolean; shelfKey?: string } = {}): Promise<SelectResult> {
    const t0 = this.now();
    this.counters.selects++;
    const results = new Map<string, TriageResult>();
    const consumer = o.consumer ?? 'user';
    // a deep scan (every top candidate was dead) walks up to deepMax candidates in wider batches; a normal one stops after batches x topN
    const topN = o.deep ? this.cfg.deepTopN : this.cfg.topN;
    const batches = o.deep ? Math.ceil(this.cfg.deepMax / topN) : Math.min(o.maxBatches ?? this.cfg.batches, this.cfg.batches);
    let pick: TriageCandidate | undefined;
    let fallback: TriageCandidate | undefined;
    // a sliding window, not batches: topN checks are in flight at once and a finished dead / unknown one frees its slot for the next
    // candidate at once. An NZB download alone takes 2-8 s (NZBgeek, 10 Dec), so waiting for a whole batch before starting the next one
    // cost Wonka three full 4.5 s caps (13.5 s). Same number of NZB downloads; the best-ranked healthy one still wins.
    const limit = batches * topN;
    const slowMs = o.deep ? 0 : (this.cfg.slowMs ?? 0);
    const started: { c: TriageCandidate; r?: TriageResult }[] = [];
    let idx = 0;
    let checked = 0;
    // the healthy slot that wins: the first in scan order, or in a deep scan the best quality rank
    const bestHealthy = (): number => {
      let best = -1;
      started.forEach((x, i) => { if (x.r?.verdict === 'healthy' && (best < 0 || (o.deep && x.c.rank < started[best]!.c.rank))) best = i; });
      return best;
    };
    // a check that ran past its cap goes on, and its answer may come while the others are still being waited for: it counts then (Mob Psycho 100,
    // 26 Dec 2026: two 1080p copies answered "healthy" just after their 8 s, 0.6 s before a copy of unknown quality was taken instead)
    const catchUp = (): void => {
      for (const x of started) {
        const v = x.r?.verdict === 'unknown' ? this.cache.get(x.c.sig) : undefined;
        if (!v || v.verdict === 'unknown') continue;
        x.r = { ...x.r!, verdict: v.verdict, reason: v.reason };
        results.set(x.c.sig, x.r);
      }
    };
    await new Promise<void>((resolve) => {
      let graceTimer: NodeJS.Timeout | undefined;
      let done = false;
      let inFlight = 0;
      const finish = () => { if (done) return; done = true; if (graceTimer) clearTimeout(graceTimer); resolve(); };
      const check = () => {
        if (done) return;
        catchUp();
        const firstHealthy = bestHealthy();
        if (firstHealthy >= 0) {
          const best = started[firstHealthy]!;
          // "ahead" is scan order normally; a deep scan walks newest first, so there it is the arr's quality rank (a live 2160p found in
          // the same scan beats a newer live 1080p that answered first)
          const ahead = o.deep ? started.filter((x) => !x.r && x.c.rank < best.c.rank) : started.slice(0, firstHealthy).filter((x) => !x.r);
          if (!ahead.length) return finish();
          // never trade picture for speed: a better-ranked copy of a higher resolution than the healthy one is waited for until it answers
          // (its own perCandidateMs cap still bounds it); grace only applies between copies of the same resolution
          const res = titleRes(best.c.title);
          if (ahead.some((x) => titleRes(x.c.title) > res || (x.c.bothAudio && !best.c.bothAudio) || (x.c.theatrical && !best.c.theatrical) || (best.c.elsewhere && !x.c.elsewhere))) return;
          if (!graceTimer) { graceTimer = setTimeout(finish, this.cfg.graceMs); graceTimer.unref?.(); }
          return; // a healthy one is in hand: start nothing new
        }
        // fill the free slots
        while (inFlight < topN && checked < limit && idx < cands.length) {
          const c = cands[idx++]!;
          const hit = this.cache.get(c.sig);
          if (hit?.verdict === 'dead') {
            this.counters.cacheHits++;
            results.set(c.sig, { sig: c.sig, verdict: 'dead', reason: hit.reason, ms: 0, cached: true, sampled: 0, missing: 0, errors: 0 });
            continue;
          }
          const slot: { c: TriageCandidate; r?: TriageResult; freed?: boolean } = { c };
          started.push(slot);
          inFlight++;
          checked++;
          this.counters.candidates++;
          // a slow check (its NZB download alone can pass 8 s on a busy NZBgeek: Severance S01E02, 10 Dec 2026, three 8 s timeouts in a row) stops
          // holding its slot after slowMs, so the next candidate starts while it keeps running; at most 2 x topN checks are outstanding
          let slowT: NodeJS.Timeout | undefined;
          if (slowMs > 0) {
            slowT = setTimeout(() => {
              if (slot.r || slot.freed || started.filter((x) => !x.r).length >= topN * 2) return;
              slot.freed = true;
              inFlight--;
              check();
            }, slowMs);
            slowT.unref?.();
          }
          this.triageOne(c, consumer).then((r) => { slot.r = r; results.set(c.sig, r); }, (e) => { slot.r = { sig: c.sig, verdict: 'unknown', reason: String((e as Error)?.message ?? e).slice(0, 100), ms: 0, cached: false, sampled: 0, missing: 0, errors: 1 }; })
            .finally(() => { if (slowT) clearTimeout(slowT); if (!slot.freed) inFlight--; check(); });
        }
        if (inFlight === 0 && started.some((x) => !x.r)) return; // only freed slow checks are left: their own finish calls check() again
        if (inFlight === 0) finish();
      };
      check();
    });
    catchUp();
    const hi = bestHealthy();
    if (hi >= 0) pick = started[hi]!.c;
    else {
      // an unchecked fallback is only a copy the arr can actually fetch: one whose indexer refuses NZB downloads would fail its grab the same
      // way, with no failed-download event to move on from (12 Dec 2026, Weathering with You: 3 min on a Usenet-Crawler copy that answered 429)
      const ui = started.findIndex((x) => (x.r ? x.r.verdict === 'unknown' && !x.r.refused : !this.refuses(x.c)));
      if (ui >= 0) fallback = started[ui]!.c;
    }
    // healthy copies are remembered for this title (a later Play gets them even if the arr can't see them)
    if (o.shelfKey) for (const x of started) if (x.r?.verdict === 'healthy') this.shelve(o.shelfKey, x.c);
    const all = [...results.values()];
    const deadCount = all.filter((r) => r.verdict === 'dead').length;
    const unknownCount = all.filter((r) => r.verdict === 'unknown').length;
    const ms = this.now() - t0;
    this.durations.push(ms);
    if (this.durations.length > 200) this.durations.shift();
    const res: SelectResult = { ...(pick ? { pick } : {}), ...(!pick && fallback ? { fallback } : {}), results, triaged: all.length, deadCount, unknownCount, ms, allDead: !pick && !fallback && deadCount > 0 };
    this.audit('release.triage', o.itemKey ?? '', true, { mode: this.cfg.mode, ...(o.deep ? { deep: true } : {}), triaged: all.length, dead: deadCount, unknown: unknownCount, pickedRank: pick?.rank, fallbackRank: fallback?.rank, ms, reasons: all.slice(0, 12).map((r) => `${r.verdict}:${(cands.find((c) => c.sig === r.sig)?.title ?? '').slice(0, 80)}: ${r.reason.slice(0, 60)}`) });
    return res;
  }

  summary(): Record<string, unknown> {
    const d = [...this.durations].sort((a, b) => a - b);
    const q = (p: number) => (d.length ? d[Math.min(d.length - 1, Math.floor(p * d.length))] : null);
    return { mode: this.cfg.mode, topN: this.cfg.topN, counters: this.counters, cache: this.cache.counts(), book: this.book.size, selectMs: { n: d.length, p50: q(0.5), p95: q(0.95) } };
  }
}


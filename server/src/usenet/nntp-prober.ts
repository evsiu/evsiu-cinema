// NntpArticleProber: decides, from the provider's own answers, whether a blocklisted release is really bad.
//   1. get the release's NZB (nzb-source.ts strategies)
//   2. STAT EVERY segment of the main files (par2 and extras are ignored for the verdict)
//   3. BODY-fetch the first, middle and last segment of the biggest main file and check the yEnc header / size / CRC
//   4. judge() — see docs/blocklist-policy.md:
//        dead    ≥ DEAD_FRAC (1 %) of the main segments are missing/corrupt, OR a run of ≥ DEAD_RUN (4) in a row, OR any gap with no par2 to
//                repair it, OR an executable payload. Missing is a hard fact only because the provider said 430.
//        alive   every segment answered, thresholds not reached, BODY samples intact
//        unknown anything else: NZB unobtainable, connection errors, deadline hit. Errors are NEVER counted as missing.
import type { ArticleProber, BlocklistArr, BlocklistEntry, ProbeResult } from '../pipeline/blocklist-audit';
import type { ArticleSource, StatResult } from './nntp';
import { EXEC_RX, type Nzb } from './nzb';
import { DEFAULT_STRATEGIES, obtainNzb, type NzbCtx, type NzbStrategy, type ProwlarrEndpoint } from './nzb-source';
import { inspectYenc } from './yenc';
import { envNumber } from '../envparse';

export interface ProbePolicy {
  /** dead when missing / total (main segments) ≥ this */
  deadFrac: number;
  /** dead when this many consecutive segments of one file are missing */
  deadRun: number;
  /** a gap with no par2 in the NZB cannot be repaired: dead */
  needPar2ForGaps: boolean;
  /** wall-clock cap for the STAT pass (ms); ids not answered by then are errors → unknown unless already dead */
  maxMs: number;
  /** BODY samples (first, middle, last) */
  bodySamples: boolean;
  /** BLOCKLIST_REQUIRE_DIRECT_MEDIA=on: alive only if a main file is a plain video file (the AltMount v0.3.2 rule). Default off since
   *  AltMount 0.4 imports RAR / 7z sets; such a set is judged strictly instead (any missing article = dead, see judge) */
  requireDirectMedia: boolean;
}

export const DEFAULT_POLICY: ProbePolicy = { deadFrac: 0.01, deadRun: 4, needPar2ForGaps: true, maxMs: 180_000, bodySamples: true, requireDirectMedia: false };
export const VIDEO_RX = /\.(mkv|mp4|avi|ts|m4v|mov|wmv|mpe?g)$/i;
export const ARCHIVE_RX = /\.(rar|r\d{2,3}|7z(\.\d+)?|\d{3})$/i;

export function probePolicyFromEnv(env: NodeJS.ProcessEnv = process.env): ProbePolicy {
  return {
    deadFrac: Math.max(0, envNumber(env.BLOCKLIST_DEAD_FRAC, DEFAULT_POLICY.deadFrac)),
    deadRun: Math.max(1, Math.floor(envNumber(env.BLOCKLIST_DEAD_RUN, DEFAULT_POLICY.deadRun))),
    needPar2ForGaps: (env.BLOCKLIST_GAP_NEEDS_PAR2 ?? 'on').toLowerCase() !== 'off',
    maxMs: envNumber(env.NNTP_PROBE_MAX_SEC, 180) * 1000,
    bodySamples: (env.NNTP_PROBE_BODY ?? 'on').toLowerCase() !== 'off',
    requireDirectMedia: (env.BLOCKLIST_REQUIRE_DIRECT_MEDIA ?? 'off').toLowerCase() === 'on',
  };
}

export interface FileTally {
  name: string;
  total: number;
  missing: number;
  errors: number;
  longestRun: number;
}

export interface Tally {
  files: FileTally[];
  par2Files: number;
  executable?: string;
  /** BODY samples that were fetched / found bad (consistently, after a re-fetch) / could not be fetched */
  bodyChecked: number;
  bodyBad: number;
  bodyErrors: number;
  /** segments the BODY check proved bad that STAT had called present (counted once) */
  extraBad: number;
  /** the main files are a RAR / 7z set (no plain video) */
  archiveSet?: boolean;
}

/** pure verdict from counts; every threshold lives here and is unit-tested */
export function judge(t: Tally, policy: ProbePolicy = DEFAULT_POLICY): Omit<ProbeResult, 'strategy'> {
  const total = t.files.reduce((n, f) => n + f.total, 0);
  const statMissing = t.files.reduce((n, f) => n + f.missing, 0);
  const errors = t.files.reduce((n, f) => n + f.errors, 0) + t.bodyErrors;
  const missing = statMissing + t.extraBad;
  const longestRun = Math.max(0, ...t.files.map((f) => f.longestRun));
  const base = { segments: total, missing, errors, par2: t.par2Files, longestRun, bodyChecked: t.bodyChecked, bodyBad: t.bodyBad };
  if (t.executable) return { ...base, verdict: 'dead', reason: `executable payload (${t.executable})` };
  if (total === 0) return { ...base, verdict: 'unknown', reason: 'NZB has no main-file segments' };
  const frac = missing / total;
  const pct = `${(frac * 100).toFixed(2)}%`;
  if (missing > 0) {
    // AltMount streams a RAR / 7z set without par2 repair: one missing article in any volume dooms the whole set there
    if (t.archiveSet) return { ...base, verdict: 'dead', reason: `${missing}/${total} segments missing in a RAR/7z set (not streamable with any gap)` };
    if (frac >= policy.deadFrac) return { ...base, verdict: 'dead', reason: `${missing}/${total} segments missing (${pct} ≥ ${(policy.deadFrac * 100).toFixed(2)}%)` };
    if (longestRun >= policy.deadRun) return { ...base, verdict: 'dead', reason: `${longestRun} consecutive segments missing` };
    if (policy.needPar2ForGaps && t.par2Files === 0) return { ...base, verdict: 'dead', reason: `${missing}/${total} segments missing and no par2 to repair them` };
  }
  if (errors > 0) return { ...base, verdict: 'unknown', reason: `${errors} probe error(s), cannot tell${missing ? ` (${missing} missing so far)` : ''}` };
  return { ...base, verdict: 'alive', reason: missing ? `${missing}/${total} segments missing (${pct}), within par2 repair budget` : `all ${total} segments present` };
}

/** consecutive missing segments by segment number order within one file */
export function longestMissingRun(states: ('present' | 'missing' | 'error')[]): number {
  let best = 0;
  let cur = 0;
  for (const s of states) {
    cur = s === 'missing' ? cur + 1 : 0;
    best = Math.max(best, cur);
  }
  return best;
}

/** STAT everything, BODY a few, tally. `src` is the NNTP client (or a fake). */
export async function verifyNzb(nzb: Nzb, src: ArticleSource, policy: ProbePolicy = DEFAULT_POLICY): Promise<Omit<ProbeResult, 'strategy'>> {
  let main = nzb.files.filter((f) => f.main);
  if (!main.length) main = nzb.files.filter((f) => !f.par2);
  const par2Files = nzb.files.filter((f) => f.par2).length;
  const exe = main.find((f) => EXEC_RX.test(f.name));
  const archiveSet = !main.some((f) => VIDEO_RX.test(f.name)) && main.some((f) => ARCHIVE_RX.test(f.name));
  const tally: Tally = { files: [], par2Files, bodyChecked: 0, bodyBad: 0, bodyErrors: 0, extraBad: 0, ...(exe ? { executable: exe.name } : {}), ...(archiveSet ? { archiveSet } : {}) };
  if (exe) return judge(tally, policy);
  if (policy.requireDirectMedia && !main.some((f) => VIDEO_RX.test(f.name))) {
    return { segments: 0, missing: 0, errors: 0, par2: par2Files, longestRun: 0, bodyChecked: 0, bodyBad: 0, verdict: 'unknown', reason: 'no plain video file in the NZB (RAR-packed or obfuscated): AltMount cannot import it, left as is' };
  }
  const ids = main.flatMap((f) => f.segments.map((s) => s.id));
  const stats = await src.statMany(ids, { deadline: Date.now() + policy.maxMs });
  const byId = new Map<string, StatResult>();
  stats.forEach((s) => byId.set(s.id, s));
  const missingIds = new Set<string>();
  for (const f of main) {
    const states = f.segments.map((s) => byId.get(s.id)?.state ?? 'error');
    f.segments.forEach((s, i) => states[i] === 'missing' && missingIds.add(s.id));
    tally.files.push({ name: f.name, total: f.segments.length, missing: states.filter((s) => s === 'missing').length, errors: states.filter((s) => s === 'error').length, longestRun: longestMissingRun(states) });
  }
  // BODY: first, middle, last segment of the biggest main file that STAT found present
  if (policy.bodySamples) {
    const big = [...main].sort((a, b) => b.bytes - a.bytes)[0];
    const segs = big.segments;
    const picks = [...new Set([0, Math.floor((segs.length - 1) / 2), segs.length - 1])].map((i) => segs[i]).filter((s) => byId.get(s.id)?.state === 'present');
    for (const s of picks) {
      const sample = async () => {
        const r = await src.body(s.id);
        if (r.state === 'error') return { kind: 'error' as const, detail: r.detail };
        if (r.state === 'missing') return { kind: 'missing' as const };
        const y = inspectYenc(r.data ?? Buffer.alloc(0));
        return y.ok ? { kind: 'ok' as const } : { kind: 'bad' as const, detail: y.reason };
      };
      let r = await sample();
      if (r.kind === 'bad') r = await sample(); // a glitch must repeat before it counts
      if (r.kind === 'error') {
        tally.bodyErrors++;
        continue;
      }
      tally.bodyChecked++;
      if (r.kind === 'ok') continue;
      tally.bodyBad++;
      if (!missingIds.has(s.id)) tally.extraBad++;
    }
  }
  return judge(tally, policy);
}

export interface NntpProberDeps {
  src: ArticleSource;
  fetchImpl?: typeof fetch;
  prowlarr?: ProwlarrEndpoint;
  strategies?: NzbStrategy[];
  policy?: ProbePolicy;
  /** most probes (NZB fetches) per blocklist entry in a rolling 24 h (default 3, PROBE_MAX_PER_ENTRY_DAY) */
  maxPerEntryPerDay?: number;
  now?: () => number;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
}

const unknownResult = (reason: string, errors = 0): Omit<ProbeResult, 'strategy'> => ({ verdict: 'unknown', reason, segments: 0, missing: 0, errors, par2: 0, longestRun: 0, bodyChecked: 0, bodyBad: 0 });

export class NntpArticleProber implements ArticleProber {
  /** probes per release key, last 24 h */
  private tries = new Map<string, number[]>();
  /** provider precheck result, reused briefly so a sweep of 6 entries pings once */
  private provider: { at: number; ok: boolean; detail?: string } | null = null;

  constructor(private d: NntpProberDeps) {}

  private now = (): number => (this.d.now ?? Date.now)();

  /** provider reachable? (login + STAT, no indexer involved). A failure is remembered for a minute, a success for 30 s. */
  private async providerUp(): Promise<{ ok: boolean; detail?: string }> {
    if (!this.d.src.ping) return { ok: true };
    const t = this.now();
    if (this.provider && t - this.provider.at < (this.provider.ok ? 30_000 : 60_000)) return this.provider;
    let r: { ok: boolean; detail?: string };
    try {
      r = await this.d.src.ping();
    } catch (e) {
      r = { ok: false, detail: String((e as Error).message).slice(0, 100) };
    }
    this.provider = { at: t, ...r };
    return r;
  }

  async probe(entry: BlocklistEntry, arr: BlocklistArr): Promise<ProbeResult | null> {
    // 1. the provider first: an outage must not cost an indexer grab per probe (every one of them would end 'unknown')
    const up = await this.providerUp();
    if (!up.ok) {
      this.d.log?.('blocklist probe: provider unreachable, probe skipped (no indexer request)', { release: entry.sourceTitle, detail: up.detail });
      return unknownResult(`provider unreachable (${up.detail ?? 'no answer'}): probe skipped, no indexer request`, 1);
    }
    // 2. at most N probes per release per day
    const key = `${entry.indexer ?? ''}|${entry.sourceTitle ?? entry.id}`.toLowerCase();
    const t = this.now();
    const recent = (this.tries.get(key) ?? []).filter((x) => t - x < 86_400_000);
    if (recent.length >= (this.d.maxPerEntryPerDay ?? 3)) {
      this.tries.set(key, recent);
      return unknownResult(`probed ${recent.length} times in 24 h already: not again today`);
    }
    this.tries.set(key, [...recent, t]);
    if (this.tries.size > 2000) this.tries.delete(this.tries.keys().next().value as string);
    const ctx: NzbCtx = { entry, arr, fetchImpl: this.d.fetchImpl ?? fetch, prowlarr: this.d.prowlarr, log: this.d.log };
    const got = await obtainNzb(ctx, this.d.strategies ?? DEFAULT_STRATEGIES);
    if ('tried' in got) {
      this.d.log?.('blocklist probe: NZB unobtainable', { release: entry.sourceTitle, tried: got.tried });
      return { verdict: 'unknown', reason: `NZB unobtainable (${got.tried.map((t) => `${t.strategy}: ${t.outcome}`).join('; ')})`, segments: 0, missing: 0, errors: 0, par2: 0, longestRun: 0, bodyChecked: 0, bodyBad: 0 };
    }
    try {
      const r = await verifyNzb(got.nzb, this.d.src, this.d.policy ?? DEFAULT_POLICY);
      return { ...r, strategy: got.strategy };
    } catch (e) {
      return { verdict: 'unknown', reason: `probe failed: ${String((e as Error).message).slice(0, 120)}`, segments: 0, missing: 0, errors: 1, par2: 0, longestRun: 0, bodyChecked: 0, bodyBad: 0, strategy: got.strategy };
    }
  }
}

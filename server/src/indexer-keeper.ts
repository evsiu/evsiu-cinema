// Indexer keeper. Sonarr / Radarr put an indexer into failure back-off after a few errors (a timeout, a 5xx from Prowlarr, an
// API-limit blip) and then search with "0 active indexers": every search returns nothing and the title looks "not available",
// although the releases exist (2026-11-02: 5 minutes of "Finding a source" for a copy that was one search away). The back-off
// grows with every failure and nothing resets it until a later successful call. This module notices it (arr /health) and resets it
// at once by TESTING each enabled indexer (POST /api/v3/indexer/test; a passing test clears the status), so searches resume in seconds.
//
//   · only when /health reports IndexerStatusCheck / IndexerSearchCheck / IndexerRssCheck (nothing is tested while healthy)
//   · each indexer is tested at most once per KEEPER_MIN_GAP_SEC (default 90); one that has been failing > 6 h
//     (IndexerLongTermStatusCheck) at most once per KEEPER_LONGTERM_GAP_MIN (default 60), because a dead indexer must not be hammered
//   · a test is one cheap capabilities-style request, not a search, so it does not spend the indexer's daily search allowance
//   · ensure() is the on-demand path (a title found no release / a search saw 0 indexers); tick() is the periodic one
import { arrCall, envNumber } from './arrhttp';
import type { BlocklistArr } from './blocklist-audit';

export interface KeeperDeps {
  instances: BlocklistArr[];
  fetchImpl: typeof fetch;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
}

export interface KeeperConfig {
  everySec: number;
  minGapMs: number;
  longTermGapMs: number;
  enabled: boolean;
}

export const keeperConfigFromEnv = (env: NodeJS.ProcessEnv = process.env): KeeperConfig => ({
  enabled: (env.INDEXER_KEEPER ?? 'on').toLowerCase() !== 'off',
  everySec: envNumber(env.KEEPER_EVERY_SEC, 180),
  minGapMs: envNumber(env.KEEPER_MIN_GAP_SEC, 90) * 1000,
  longTermGapMs: envNumber(env.KEEPER_LONGTERM_GAP_MIN, 60) * 60_000,
});

interface Health { source?: string; type?: string; message?: string }
interface ArrIndexer { id: number; name: string; enableRss?: boolean; enableAutomaticSearch?: boolean; enableInteractiveSearch?: boolean; [k: string]: unknown }

const BACKOFF = /^Indexer(Status|Search|Rss)Check$/;
const LONG = /^IndexerLongTermStatusCheck$/;

export interface KeeperResult { instance: string; unavailable: boolean; tested: string[]; cleared: string[]; failed: string[] }

export class IndexerKeeper {
  private last = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<KeeperResult[]>;
  private lastEnsure = 0;
  private now: () => number;
  /** what the last pass found (the stats endpoint shows it) */
  lastRun: { at: number; results: KeeperResult[] } | null = null;

  constructor(private cfg: KeeperConfig, private deps: KeeperDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    if (!this.cfg.enabled || this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(() => undefined), this.cfg.everySec * 1000);
    this.timer.unref?.();
    setTimeout(() => void this.tick().catch(() => undefined), 5000).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** on demand (a search came back empty, a title page found nothing): at most one pass per 20 s, shares an in-flight pass */
  async ensure(): Promise<KeeperResult[]> {
    if (!this.cfg.enabled) return [];
    if (this.running) return this.running;
    if (this.now() - this.lastEnsure < 20_000) return this.lastRun?.results ?? [];
    this.lastEnsure = this.now();
    return this.tick();
  }

  tick(): Promise<KeeperResult[]> {
    if (this.running) return this.running;
    this.running = (async () => {
      const results: KeeperResult[] = [];
      for (const inst of this.deps.instances) results.push(await this.pass(inst).catch((e) => ({ instance: inst.name, unavailable: false, tested: [], cleared: [], failed: [`error: ${(e as Error).message}`] })));
      this.lastRun = { at: this.now(), results };
      return results;
    })().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async pass(inst: BlocklistArr): Promise<KeeperResult> {
    const out: KeeperResult = { instance: inst.name, unavailable: false, tested: [], cleared: [], failed: [] };
    const call = <T>(m: 'GET' | 'POST', p: string, body?: unknown) => arrCall<T>(this.deps.fetchImpl, inst.e, m, p, {}, body, 60_000);
    const health = await call<Health[]>('GET', '/api/v3/health');
    const bad = (health ?? []).filter((h) => BACKOFF.test(h.source ?? ''));
    if (!bad.length) return out;
    out.unavailable = true;
    const longTerm = (health ?? []).filter((h) => LONG.test(h.source ?? '')).map((h) => h.message ?? '').join(' ');
    const indexers = await call<ArrIndexer[]>('GET', '/api/v3/indexer');
    for (const ix of indexers ?? []) {
      if (!(ix.enableRss || ix.enableAutomaticSearch || ix.enableInteractiveSearch)) continue;
      const key = `${inst.name}:${ix.id}`;
      const gap = longTerm.includes(ix.name) ? this.cfg.longTermGapMs : this.cfg.minGapMs;
      if (this.now() - (this.last.get(key) ?? 0) < gap) continue;
      this.last.set(key, this.now());
      out.tested.push(ix.name);
      try {
        await call('POST', '/api/v3/indexer/test', ix);
        out.cleared.push(ix.name);
      } catch (e) {
        out.failed.push(`${ix.name}: ${(e as Error).message}`);
      }
    }
    if (out.tested.length) this.deps.log?.('indexer keeper', { instance: inst.name, tested: out.tested, cleared: out.cleared, failed: out.failed });
    return out;
  }
}

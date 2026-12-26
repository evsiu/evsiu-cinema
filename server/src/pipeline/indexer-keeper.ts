// Indexer keeper. Sonarr / Radarr put an indexer into failure back-off after a few errors (a timeout, a 5xx from Prowlarr, an
// API-limit blip) and then search with "0 active indexers": every search returns nothing and the title looks "not available",
// although the releases exist (2026-11-02: 5 minutes of "Finding a source" for a copy that was one search away). The back-off
// grows with every failure and nothing resets it until a later successful call. This module notices it (arr /health) and resets it
// at once by TESTING each enabled indexer (POST /api/v3/indexer/test; a passing test clears the status), so searches resume in seconds.
//
//   · only when /health reports IndexerStatusCheck / IndexerSearchCheck / IndexerRssCheck (nothing is tested while healthy)
//   · only the indexers NAMED in those health messages are tested ("Indexers unavailable due to failures: NZBgeek (Prowlarr)");
//     a message that names none ("All search-capable indexers are temporarily unavailable") tests every enabled indexer
//   · per indexer the spacing grows with every test that did not clear it: KEEPER_MIN_GAP_SEC (default 90), then 3 min, 9 min, 27 min,
//     capped at 30 min; a passing test, or a clean /health, resets it. One that has been failing > 6 h (IndexerLongTermStatusCheck)
//     waits at least KEEPER_LONGTERM_GAP_MIN (default 60), because a dead indexer (e.g. Usenet-Crawler answering 429) must not be hammered
//   · a Newznab test issues one API query (a capabilities-style request): cheap, but it is NOT free — it can count against an indexer's
//     API-hit limit, which is why failing indexers are spaced out instead of tested on every pass
//   · ensure() is the on-demand path (a title found no release / a search saw 0 indexers); tick() is the periodic one
import { arrCall } from '../arr/arrhttp';
import { envNumber } from '../envparse';
import type { BlocklistArr } from './blocklist-audit';
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';

export interface KeeperDeps {
  instances: BlocklistArr[];
  fetchImpl: typeof fetch;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  /** the shared indexer ledger (default: the process-wide one); each indexer test costs one 'keeper' request */
  budget?: SharedIndexerBudget;
}

export interface KeeperConfig {
  everySec: number;
  minGapMs: number;
  longTermGapMs: number;
  enabled: boolean;
}

/** 90 s (the configured minimum), then 3 min, 9 min, 27 min …, never more than 30 min */
export const KEEPER_GAP_CAP_MS = 30 * 60_000;
export function keeperGapMs(minGapMs: number, fails: number): number {
  if (fails <= 0) return minGapMs;
  return Math.min(KEEPER_GAP_CAP_MS, Math.max(minGapMs, 180_000 * 3 ** (fails - 1)));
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

export interface KeeperResult { instance: string; unavailable: boolean; tested: string[]; cleared: string[]; failed: string[]; /** indexers left alone this pass because the shared budget refused */ budgetSkipped?: string[] }

export class IndexerKeeper {
  private last = new Map<string, number>();
  /** consecutive tests that did not clear the indexer */
  private fails = new Map<string, number>();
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

  /** the indexers answer Prowlarr again (prowlarr-keeper.ts): test them now, whatever the spacing had grown to meanwhile */
  async wake(): Promise<KeeperResult[]> {
    if (!this.cfg.enabled) return [];
    await this.running;
    this.last.clear();
    this.fails.clear();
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
    if (!bad.length) {
      // clean: forget the spacing so the next incident starts at the short gap again
      for (const k of [...this.last.keys()]) if (k.startsWith(`${inst.name}:`)) this.last.delete(k);
      for (const k of [...this.fails.keys()]) if (k.startsWith(`${inst.name}:`)) this.fails.delete(k);
      return out;
    }
    out.unavailable = true;
    const named = bad.map((h) => h.message ?? '').join(' | ');
    const longTerm = (health ?? []).filter((h) => LONG.test(h.source ?? '')).map((h) => h.message ?? '').join(' ');
    const indexers = await call<ArrIndexer[]>('GET', '/api/v3/indexer');
    const enabled = (indexers ?? []).filter((ix) => ix.enableRss || ix.enableAutomaticSearch || ix.enableInteractiveSearch);
    const mentioned = enabled.filter((ix) => ix.name && named.includes(ix.name));
    for (const ix of mentioned.length ? mentioned : enabled) {
      const key = `${inst.name}:${ix.id}`;
      const spaced = keeperGapMs(this.cfg.minGapMs, this.fails.get(key) ?? 0);
      const gap = longTerm.includes(ix.name) ? Math.max(spaced, this.cfg.longTermGapMs) : spaced;
      if (this.now() - (this.last.get(key) ?? 0) < gap) continue;
      // the shared budget: a refusal skips this indexer for this pass (its spacing is not touched, the next pass asks again)
      if (!(this.deps.budget ?? sharedIndexerBudget()).take('keeper').ok) {
        (out.budgetSkipped ??= []).push(ix.name);
        continue;
      }
      this.last.set(key, this.now());
      out.tested.push(ix.name);
      try {
        await call('POST', '/api/v3/indexer/test', ix);
        out.cleared.push(ix.name);
        this.fails.delete(key);
      } catch (e) {
        this.fails.set(key, (this.fails.get(key) ?? 0) + 1);
        out.failed.push(`${ix.name}: ${(e as Error).message}`);
      }
    }
    if (out.tested.length) this.deps.log?.('indexer keeper', { instance: inst.name, tested: out.tested, cleared: out.cleared, failed: out.failed });
    return out;
  }
}

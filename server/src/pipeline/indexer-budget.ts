// One shared indexer budget. Every search or NZB grab that reaches a paid Usenet indexer (through Prowlarr or straight through
// Radarr / Sonarr) costs API quota, and NZBgeek disables a key that is asked too much: it was disabled after 2044 searches in
// 8 hours, spent by six independent counters (availability checks, blocklist audit, NZB probes, healer re-search, researcher, keeper).
//
// This module is the single rolling-24h ledger they all draw from. Consumers have a priority and a reserve:
//   user      a person pressed Play / Get (highest; never starved while the total lasts)
//   research  the Researcher's automatic re-searches        heal      the healer's re-search after it dropped a dead file
//   prober    NZB grabs for the blocklist prober            audit     the blocklist audit's own search fallback     keeper  indexer keeper
//   findable  "is this title findable" availability checks (lowest: the first to be starved)
//   resolve   resolve-ahead (search + NNTP triage for next episode / My list / hovered titles; nothing is grabbed): capped at 15 % of the day, yields to users
//   canary    the nightly pipeline canary: 20 queries a day, keeps 20 % of the day for everyone else
//   stats     Settings > Stats' random availability sample (catalog/reach.ts): 100 a day, same reserve and yield as findable
//   gaps      Settings > Can't get re-checks (catalog/gaps.ts): search + NZB triage of titles nobody could supply, 60 a day, same reserve and yield
// A consumer may only spend while the budget left AFTER its spend is still above its reserve (findable keeps 30 %, so it stops
// first), and never more than its own per-day cap. The total is INDEXER_DAILY_TOTAL (default 1500; NZBgeek-class Usenet indexers
// tolerate roughly 1-2 thousand a day, and 2044 in 8 hours got the key disabled). Per-consumer caps: INDEXER_CAP_<NAME> (absolute).
// Persisted in the kv store so a deploy / restart does not hand out a fresh allowance.
//
// The Researcher (research.ts) and the indexer keeper adopt it later with `sharedIndexerBudget().take('research')` / `take('keeper')`.
export type BudgetConsumer = 'user' | 'research' | 'heal' | 'prober' | 'audit' | 'keeper' | 'findable' | 'resolve' | 'canary' | 'stats' | 'gaps' | 'repost';

export interface ConsumerSpec {
  /** 0 = highest */
  priority: number;
  /** fraction of the daily total that must remain AFTER this consumer's spend (0 = may use everything) */
  reserve: number;
  /** most requests this consumer may spend in a rolling 24 h */
  cap: number;
}

export interface BudgetConfig {
  total: number;
  consumers: Record<Exclude<BudgetConsumer, 'resolve' | 'canary' | 'stats' | 'gaps' | 'repost'>, ConsumerSpec> & Partial<Record<'resolve' | 'canary' | 'stats' | 'gaps' | 'repost', ConsumerSpec>>;
}

const envInt = (env: NodeJS.ProcessEnv, k: string, d: number): number => {
  const v = env[k];
  return v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : d;
};

export function budgetConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BudgetConfig {
  const total = envInt(env, 'INDEXER_DAILY_TOTAL', 1500);
  const spec = (priority: number, reserve: number, share: number, name: string): ConsumerSpec => ({ priority, reserve, cap: envInt(env, `INDEXER_CAP_${name.toUpperCase()}`, Math.floor(total * share)) });
  return {
    total,
    consumers: {
      user: spec(0, 0, 1, 'user'),
      research: spec(1, 0.05, 0.5, 'research'),
      heal: spec(1, 0.05, 0.3, 'heal'),
      prober: spec(2, 0.15, 0.2, 'prober'),
      audit: spec(2, 0.15, 0.1, 'audit'),
      keeper: spec(2, 0.15, 0.05, 'keeper'),
      findable: spec(3, 0.3, 0.27, 'findable'),
      resolve: spec(3, 0.25, 0.15, 'resolve'),
      canary: { priority: 3, reserve: 0.2, cap: envInt(env, 'INDEXER_CAP_CANARY', 20) },
      stats: { priority: 3, reserve: 0.3, cap: envInt(env, 'INDEXER_CAP_STATS', 100) },
      gaps: { priority: 3, reserve: 0.3, cap: envInt(env, 'INDEXER_CAP_GAPS', 60) },
      // the re-post feed watch (repost-feed.ts): 2-6 feed pages an hour per indexer and kind (at most ~200 a day with two indexers) while a takedown is watched
      repost: { priority: 3, reserve: 0.3, cap: envInt(env, 'INDEXER_CAP_REPOST', 300) },
    },
  };
}

/** where spends survive a restart (the state DB's kv_cache) */
export interface BudgetStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  prune?(before: number): void;
}

export interface TakeOpts {
  /** override the consumer's daily cap (Findable keeps its FINDABLE_DAILY knobs) */
  cap?: number;
  /** the caller's clock (tests); default the budget's own */
  at?: number;
}

export type DenyReason = 'total' | 'consumer' | 'reserve' | 'yield';
export interface TakeResult {
  ok: boolean;
  reason?: DenyReason;
  /** requests left in the rolling day after this call */
  remaining: number;
}

const DAY = 86_400_000;

export class SharedIndexerBudget {
  private stamps: { at: number; c: BudgetConsumer }[] = [];
  private seeded = new Set<string>();
  private userUntil = 0;
  denied: Record<string, number> = {};

  constructor(private o: { config?: () => BudgetConfig; store?: BudgetStore; now?: () => number } = {}) {
    this.store = o.store;
    if (o.store) this.loadFrom(o.store);
  }

  private get cfg(): BudgetConfig {
    return this.o.config ? this.o.config() : budgetConfigFromEnv();
  }
  private clock = (): number => (this.o.now ?? Date.now)();
  private store?: BudgetStore;

  private loadFrom(store: BudgetStore): void {
    const t = this.clock();
    try {
      store.prune?.(t - DAY);
      for (const r of store.load()) {
        if (!r.key.startsWith('u:') || t - r.at >= DAY) continue;
        this.seeded.add(r.key);
        this.stamps.push({ at: r.at, c: r.value as BudgetConsumer });
      }
    } catch {
      /* a damaged store only loses history */
    }
    this.stamps.sort((a, b) => a.at - b.at);
  }

  /** attach a store to the (process-wide) instance after the state DB is open; history in it is merged once */
  attach(store: BudgetStore): void {
    this.store = store;
    this.loadFrom(store);
  }

  /** count a spend recorded elsewhere (legacy counters); the key makes it idempotent */
  seed(key: string, consumer: BudgetConsumer, at: number): void {
    if (this.seeded.has(key) || this.clock() - at >= DAY) return;
    this.seeded.add(key);
    this.stamps.push({ at, c: consumer });
    this.stamps.sort((a, b) => a.at - b.at);
  }

  private prune(now: number): void {
    const cut = now - DAY;
    while (this.stamps.length && this.stamps[0]!.at < cut) this.stamps.shift();
  }

  private usedBy(c: BudgetConsumer): number {
    let n = 0;
    for (const s of this.stamps) if (s.c === c) n++;
    return n;
  }

  /** a person is waiting on a search / a heal is polling: the lowest-priority consumers hold off for `ms` */
  noteUserActivity(ms = 120_000, at?: number): void {
    this.userUntil = Math.max(this.userUntil, (at ?? this.clock()) + ms);
  }
  userActive(at?: number): boolean {
    return (at ?? this.clock()) < this.userUntil;
  }

  private decide(c: BudgetConsumer, n: number, o: TakeOpts): TakeResult {
    const now = o.at ?? this.clock();
    this.prune(now);
    const cfg = this.cfg;
    const spec = cfg.consumers[c] ?? { priority: 3, reserve: 0.3, cap: Math.floor(cfg.total * 0.1) };
    const used = this.stamps.length;
    const remaining = Math.max(0, cfg.total - used);
    const deny = (reason: DenyReason): TakeResult => ({ ok: false, reason, remaining });
    // availability checks yield to anything a person is waiting for
    if (spec.priority >= 3 && this.userActive(now)) return deny('yield');
    if (used + n > cfg.total) return deny('total');
    if (this.usedBy(c) + n > (o.cap ?? spec.cap)) return deny('consumer');
    if (cfg.total - used - n < spec.reserve * cfg.total) return deny('reserve');
    return { ok: true, remaining: remaining - n };
  }

  /** would `take` succeed? (spends nothing) */
  peek(c: BudgetConsumer, n = 1, o: TakeOpts = {}): TakeResult {
    return this.decide(c, n, o);
  }

  /** spend `n` requests for `c` if the rules allow it. A user spend also marks user activity. */
  take(c: BudgetConsumer, n = 1, o: TakeOpts = {}): TakeResult {
    const at = o.at ?? this.clock();
    const r = this.decide(c, n, o);
    if (c === 'user') this.noteUserActivity(120_000, at);
    if (!r.ok) {
      this.denied[`${c}:${r.reason}`] = (this.denied[`${c}:${r.reason}`] ?? 0) + 1;
      return r;
    }
    for (let i = 0; i < n; i++) {
      this.stamps.push({ at, c });
      const key = `u:${at}:${Math.random().toString(36).slice(2, 8)}`;
      this.seeded.add(key);
      try {
        this.store?.save(key, c, at);
      } catch {
        /* the in-memory ledger still holds until restart */
      }
    }
    return r;
  }

  stats(): { total: number; used: number; remaining: number; byConsumer: Record<string, number>; denied: Record<string, number>; userActive: boolean } {
    this.prune(this.clock());
    const byConsumer: Record<string, number> = {};
    for (const s of this.stamps) byConsumer[s.c] = (byConsumer[s.c] ?? 0) + 1;
    const total = this.cfg.total;
    return { total, used: this.stamps.length, remaining: Math.max(0, total - this.stamps.length), byConsumer, denied: { ...this.denied }, userActive: this.userActive() };
  }
}

let shared: SharedIndexerBudget | undefined;
/** the process-wide ledger every spender draws from */
export function sharedIndexerBudget(): SharedIndexerBudget {
  return (shared ??= new SharedIndexerBudget());
}
/** tests */
export function resetSharedIndexerBudget(b?: SharedIndexerBudget): void {
  shared = b;
}

// Settings > Stats: "how many movies / shows can we actually watch?" Nothing lists every title an indexer can supply, so the
// answer is measured, not guessed: a stratified random sample of TMDB's released titles, each asked about the same way the
// availability filter asks (findable.ts), scaled up by the size of its stratum.
//
//   strata   kind (movie / show) × TMDB vote-count tier (1000+, 100-999, 10-99, 1-9). Titles nobody has rated (0 votes) are
//            left out: they are mostly home uploads that no person will ever look for.
//   census   each stratum's size from TMDB discover's total_results. TMDB pages stop at 500 (10,000 results), so a stratum is
//            split by release date into leaves of at most 10,000; a random title is then a leaf picked by its size, a random
//            page of it and a random result on that page (uniform over the stratum). Re-counted weekly.
//   sample   a few titles a day (INDEXER_CAP_STATS, default 100; a one-off burst of up to WARMUP_DAILY until the first figure), paid from its own slice of the shared indexer budget (lowest
//            priority, keeps the 30 % reserve, yields while a person is fetching; the rails' checks have their own cap). A title on the NAS counts as available without asking.
//            Answers are kept 120 days in the state DB, so a restart keeps the sample.
//   estimate Σ stratum size × share found; the 95 % range from the binomial variance of each stratum. "ready" once every tier
//            of a kind has MIN_PER_TIER answers; "precise" once the range is within ±PRECISE_MARGIN of the figure. Until then the
//            page shows the range with the figure: one obscure-tier answer can move a thin sample by tens of thousands
//            (11 Dec: 11 misses in the 384,445-film 1-9 vote tier took the movie figure from 111,839 to 84,017, range 25k-143k).
export type ReachKind = 'movie' | 'show';

export interface ReachTitle {
  id: number;
  title: string;
  /** TMDB's original title when it differs (a foreign film is often released under it, not under its English name) */
  originalTitle?: string;
  year?: number;
}

export interface ReachDeps {
  /** TMDB discover: total_results and one page of results (TMDB parameter names) */
  discover(kind: ReachKind, params: Record<string, string | number>, page: number): Promise<{ totalResults: number; results: ReachTitle[] }>;
  /** true: an indexer has it · false: none does · undefined: could not ask now (not recorded). `cap`: today's allowance */
  check(kind: ReachKind, t: ReachTitle, cap: number): Promise<boolean | undefined>;
  /** one title by id (re-asking an answer recorded before a search improvement); optional */
  lookup?(kind: ReachKind, tmdbId: number): Promise<ReachTitle | null>;
  /** already on the NAS (counts as available, costs nothing) */
  onNas(kind: ReachKind, tmdbId: number): Promise<boolean>;
  store: { load(): { key: string; value: string; at: number }[]; save(key: string, value: string, at: number): void };
  /** every recorded answer (Settings > Can't get keeps the misses: catalog/gaps.ts) */
  onAnswer?(kind: ReachKind, t: ReachTitle, ok: boolean): void;
  now?: () => number;
  rand?: () => number;
  dailySamples?: number;
  log?: (m: string, d?: unknown) => void;
}

export const TIERS: readonly { min: number; max?: number }[] = [{ min: 1000 }, { min: 100, max: 999 }, { min: 10, max: 99 }, { min: 1, max: 9 }];
const KINDS: readonly ReachKind[] = ['movie', 'show'];
/** TMDB discover pages stop at 500 × 20 */
const LEAF_MAX = 10_000;
const PER_PAGE = 20;
const DAY = 86_400_000;
const CENSUS_MS = 7 * DAY;
const SAMPLE_MS = 120 * DAY;
export const MIN_PER_TIER = 8;
/** the figure is "precise" once its 95 % range is within ±10 % of it */
export const PRECISE_MARGIN = 0.1;
/** steady checks a day once warm (INDEXER_CAP_STATS): about 7 % of the shared indexer budget; brings the movie figure within
 * ±10 % in about two weeks (the 1-9 vote tier, ~5 % found, needs a few hundred answers) */
export const STEADY_DAILY = 100;
/** until every tier has MIN_PER_TIER answers the first figure is the goal: one short burst (8 tiers x 8 = 64 checks, about an hour at
 * one check a minute), then the steady daily allowance */
export const WARMUP_DAILY = 72;
/** earliest release date asked about (films from 1874 exist; television from 1928) */
const START: Record<ReachKind, string> = { movie: '1870-01-01', show: '1925-01-01' };
const dateKey: Record<ReachKind, string> = { movie: 'primary_release_date', show: 'first_air_date' };

interface Leaf {
  gte: string;
  lte: string;
  n: number;
}
interface Stratum {
  total: number;
  leaves: Leaf[];
}
export type Census = Record<string, Stratum>;

const stratumKey = (kind: ReachKind, tier: number) => `${kind}|${tier}`;
const dayNum = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY);
const isoOf = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);

export class Reach {
  private census: { at: number; c: Census } | null = null;
  private building: Promise<void> | null = null;
  /** stratum → tmdbId → found */
  private samples = new Map<string, Map<number, { ok: boolean; at: number }>>();
  private sampling = false;
  private readonly now: () => number;
  private readonly rand: () => number;

  constructor(private d: ReachDeps) {
    this.now = d.now ?? Date.now;
    this.rand = d.rand ?? Math.random;
    for (const r of d.store.load()) {
      if (r.key === 'census') {
        try {
          this.census = { at: r.at, c: JSON.parse(r.value) as Census };
        } catch { /* re-counted */ }
        continue;
      }
      // s|kind|tier|tmdbId
      const [p, kind, tier, id] = r.key.split('|');
      if (p !== 's' || !kind || tier === undefined || !id || this.now() - r.at > SAMPLE_MS) continue;
      const ok = r.value === '1';
      this.record(`${kind}|${tier}`, Number(id), ok, r.at);
      // a "not found" from before the search asked by original / alternative titles (value '0'; now 'n') is asked once more
      if (r.value === '0') this.recheck.push({ kind: kind as ReachKind, tier: Number(tier), id: Number(id) });
    }
  }

  /** legacy misses to ask again (they keep counting as found / not found as recorded until then) */
  private recheck: { kind: ReachKind; tier: number; id: number }[] = [];

  private record(sk: string, id: number, ok: boolean, at: number): void {
    let m = this.samples.get(sk);
    if (!m) this.samples.set(sk, (m = new Map()));
    m.set(id, { ok, at });
  }

  private tierParams(kind: ReachKind, tier: number, gte: string, lte: string): Record<string, string | number> {
    const t = TIERS[tier]!;
    return {
      [`${dateKey[kind]}.gte`]: gte,
      [`${dateKey[kind]}.lte`]: lte,
      'vote_count.gte': t.min,
      ...(t.max !== undefined ? { 'vote_count.lte': t.max } : {}),
      ...(kind === 'movie' ? { include_video: 'false' } : {}),
    };
  }

  /** split [gte, lte] until every leaf is small enough to page through (a one-day leaf is kept whatever its size) */
  private async leaves(kind: ReachKind, tier: number, gte: string, lte: string, out: Leaf[], depth = 0): Promise<void> {
    const n = (await this.d.discover(kind, this.tierParams(kind, tier, gte, lte), 1)).totalResults;
    if (!n) return;
    const a = dayNum(gte);
    const b = dayNum(lte);
    if (n <= LEAF_MAX || b <= a || depth > 24) {
      out.push({ gte, lte, n });
      return;
    }
    const mid = Math.floor((a + b) / 2);
    await this.leaves(kind, tier, gte, isoOf(mid), out, depth + 1);
    await this.leaves(kind, tier, isoOf(mid + 1), lte, out, depth + 1);
  }

  /** count every stratum (weekly; a failed count keeps the previous census) */
  async buildCensus(force = false): Promise<void> {
    if (!force && this.census && this.now() - this.census.at < CENSUS_MS) return;
    this.building ??= (async () => {
      const today = isoOf(Math.floor(this.now() / DAY));
      const c: Census = {};
      for (const kind of KINDS)
        for (let tier = 0; tier < TIERS.length; tier++) {
          const leaves: Leaf[] = [];
          await this.leaves(kind, tier, START[kind], today, leaves);
          c[stratumKey(kind, tier)] = { total: leaves.reduce((s, l) => s + l.n, 0), leaves };
        }
      this.census = { at: this.now(), c };
      this.d.store.save('census', JSON.stringify(c), this.now());
      this.d.log?.('reach census', Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.total])));
    })()
      .catch((err) => this.d.log?.('reach census failed', String(err)))
      .finally(() => (this.building = null));
    return this.building;
  }

  private sampledToday(): number {
    let n = 0;
    const since = this.now() - DAY;
    for (const m of this.samples.values()) for (const v of m.values()) if (v.at >= since) n++;
    return n;
  }

  /** the stratum whose next answer narrows the total the most (Neyman: size × spread ÷ answers so far) */
  private nextStratum(c: Census): { kind: ReachKind; tier: number } | null {
    let best: { kind: ReachKind; tier: number; w: number } | null = null;
    for (const kind of KINDS)
      for (let tier = 0; tier < TIERS.length; tier++) {
        const st = c[stratumKey(kind, tier)];
        if (!st?.total) continue;
        const m = this.samples.get(stratumKey(kind, tier));
        const n = m?.size ?? 0;
        const x = m ? [...m.values()].filter((v) => v.ok).length : 0;
        const p = (x + 1) / (n + 2);
        // a tier below the minimum goes first, whatever its size, so every kind becomes "ready"
        const w = (n < MIN_PER_TIER ? 1e12 : 0) + (st.total * Math.sqrt(p * (1 - p))) / (n + 1);
        if (!best || w > best.w) best = { kind, tier, w };
      }
    return best;
  }

  /** one random title of a stratum: a leaf by its size, a page, a result */
  private async pick(kind: ReachKind, tier: number, st: Stratum): Promise<ReachTitle | null> {
    let r = this.rand() * st.total;
    const leaf = st.leaves.find((l) => (r -= l.n) < 0) ?? st.leaves[st.leaves.length - 1];
    if (!leaf) return null;
    const pages = Math.max(1, Math.min(500, Math.ceil(Math.min(leaf.n, LEAF_MAX) / PER_PAGE)));
    const page = 1 + Math.floor(this.rand() * pages);
    const res = (await this.d.discover(kind, this.tierParams(kind, tier, leaf.gte, leaf.lte), page)).results;
    return res.length ? res[Math.floor(this.rand() * res.length)]! : null;
  }

  /** ask about one more random title, within the daily allowance (called on a timer; never by a page) */
  async step(): Promise<'sampled' | 'skipped' | 'idle'> {
    if (this.sampling) return 'idle';
    this.sampling = true;
    try {
      await this.buildCensus();
      const c = this.census?.c;
      if (!c) return 'idle';
      const cap = this.allowance();
      if (this.sampledToday() >= cap) return 'idle';
      if (this.recheck.length && this.d.lookup) {
        const o = this.recheck[0]!;
        const sk = stratumKey(o.kind, o.tier);
        const t = await this.d.lookup(o.kind, o.id);
        const ok = t ? await this.d.check(o.kind, t, cap) : false;
        if (ok === undefined) return 'skipped';
        this.recheck.shift();
        const at = this.now();
        this.record(sk, o.id, ok, at);
        if (t) this.tell(o.kind, t, ok);
        this.d.store.save(`s|${sk}|${o.id}`, ok ? '1' : 'n', at);
        return 'sampled';
      }
      const s = this.nextStratum(c);
      if (!s) return 'idle';
      const sk = stratumKey(s.kind, s.tier);
      const t = await this.pick(s.kind, s.tier, c[sk]!);
      if (!t || this.samples.get(sk)?.has(t.id)) return 'skipped';
      const ok = (await this.d.onNas(s.kind, t.id)) ? true : await this.d.check(s.kind, t, cap);
      if (ok === undefined) return 'skipped';
      const at = this.now();
      this.record(sk, t.id, ok, at);
      this.d.store.save(`s|${sk}|${t.id}`, ok ? '1' : 'n', at);
      this.tell(s.kind, t, ok);
      return 'sampled';
    } catch (err) {
      this.d.log?.('reach sample failed', String(err));
      return 'skipped';
    } finally {
      this.sampling = false;
    }
  }

  private tell(kind: ReachKind, t: ReachTitle, ok: boolean): void {
    try { this.d.onAnswer?.(kind, t, ok); } catch { /* best effort */ }
  }

  /** the sampled titles no indexer had (kind + TMDB id), for Settings > Can't get */
  misses(): { kind: ReachKind; id: number }[] {
    const out: { kind: ReachKind; id: number }[] = [];
    for (const [sk, m] of this.samples) for (const [id, v] of m) if (!v.ok) out.push({ kind: sk.split('|')[0] as ReachKind, id });
    return out;
  }

  /** every tier of both kinds has enough answers for a figure */
  warm(): boolean {
    const c = this.census?.c;
    if (!c) return false;
    for (const kind of KINDS)
      for (let tier = 0; tier < TIERS.length; tier++)
        if ((c[stratumKey(kind, tier)]?.total ?? 0) > 0 && (this.samples.get(stratumKey(kind, tier))?.size ?? 0) < MIN_PER_TIER) return false;
    return true;
  }

  /** checks allowed in a rolling day: the warm-up burst until the first figure, then the steady allowance */
  allowance(): number {
    const steady = this.d.dailySamples ?? STEADY_DAILY;
    return this.warm() ? steady : Math.max(steady, WARMUP_DAILY);
  }

  /** how long to wait before the next check: the day's allowance spread evenly (a check a minute during the warm-up burst) */
  nextDelayMs(): number {
    return this.warm() ? Math.max(60_000, Math.floor(DAY / this.allowance())) : 60_000;
  }

  /** how many titles of `kind` can be watched (`floor`: what the NAS holds, the estimate never goes below it); null before the first census */
  estimate(kind: ReachKind, floor = 0): { estimate: number; low: number; high: number; checked: number; ready: boolean; precise: boolean } | null {
    const c = this.census?.c;
    if (!c) return null;
    let est = 0;
    let variance = 0;
    let checked = 0;
    let ready = true;
    for (let tier = 0; tier < TIERS.length; tier++) {
      const N = c[stratumKey(kind, tier)]?.total ?? 0;
      const m = this.samples.get(stratumKey(kind, tier));
      const n = m?.size ?? 0;
      const x = m ? [...m.values()].filter((v) => v.ok).length : 0;
      checked += n;
      if (!N) continue;
      if (n < MIN_PER_TIER) ready = false;
      if (!n) continue;
      est += (N * x) / n;
      const p = (x + 1) / (n + 2);
      variance += (N * N * p * (1 - p)) / n;
    }
    const sd = Math.sqrt(variance);
    const e = Math.max(floor, Math.round(est));
    const low = Math.max(floor, Math.round(est - 1.96 * sd));
    const high = Math.max(e, Math.round(est + 1.96 * sd));
    const precise = ready && e > 0 && (high - low) / 2 <= PRECISE_MARGIN * e;
    return { estimate: e, low, high, checked, ready, precise };
  }

  /** for the logs / tests */
  sizes(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.census?.c ?? {}).map(([k, v]) => [k, v.total]));
  }
}

// Prowlarr keeper. After a few failed searches Prowlarr pauses an indexer for minutes, then hours, and nothing ends the pause early:
// on 23 and 26 Dec 2026 the internet line it searches through (a VPN) was down for a while, and with the line back every search still
// found nothing for up to three hours. The indexer keeper (indexer-keeper.ts) can't help: it resets Sonarr's and Radarr's own pause.
//
// This asks Prowlarr every minute whether a Usenet indexer is paused (a read of its own database, no indexer is asked) and, when one
// is, runs Prowlarr's own test of it: a test that passes ends the pause at once. What a failed test says decides what happens next:
//   no connection   the line or the site is down: tried again after 1, 1, 2, then every 5 min (one that stays out while another
//                   works: up to every 30 min). Nothing reached the indexer, so it costs nothing there
//   a refusal       a daily limit, a wrong key: more tests only make that worse, so Prowlarr's own pause is left to run out
// The same read tells people that search is down (down()), on Settings and on the page of a title that would have to be fetched.
import { sharedIndexerBudget, type SharedIndexerBudget } from './indexer-budget';

interface Indexer { id?: number; name?: string; enable?: boolean; protocol?: string; [k: string]: unknown }
interface Status { indexerId?: number; disabledTill?: string }

export interface ProwlarrKeeperDeps {
  /** read each time: the address and key can be saved on Settings › Setup */
  endpoint: () => { url: string; key: string } | undefined;
  fetchImpl?: typeof fetch;
  /** an indexer answers again: Sonarr and Radarr are told, and what was asked for meanwhile is searched again */
  onBack?: (names: string[]) => void | Promise<unknown>;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  budget?: SharedIndexerBudget;
}

export interface ProwlarrKeeperRun { paused: string[]; cleared: string[]; failed: string[] }

const EVERY_MS = 60_000;
const READ_MS = 6_000;
/** a test through a dead line only ends when Prowlarr gives up on it */
const TEST_MS = 60_000;
const GAPS_MS = [60_000, 60_000, 120_000, 300_000];
const LONE_GAP_MS = 30 * 60_000;

/** did the indexer refuse (limit, key, account), or was it never reached? Unknown words count as a refusal: the careful side */
export function neverReached(why: string): boolean {
  if (/limit|too many|\b(401|403|429)\b|api ?key|unauthori[sz]ed|forbidden|account|membership|expired/i.test(why)) return false;
  return /unable to connect|connection|timed? ?out|time-?out|network|\bdns\b|resolve|name or service|try again|temporar|unavailable|proxy|socket|ssl|\b(50[0-4]|52\d)\b/i.test(why);
}

export class ProwlarrKeeper {
  private tries = new Map<number, { n: number; next: number; refused: boolean }>();
  private timer?: NodeJS.Timeout;
  private running?: Promise<ProwlarrKeeperRun>;
  private misses = 0;
  private since = 0;
  private now: () => number;

  constructor(private d: ProwlarrKeeperDeps) {
    this.now = d.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    this.timer.unref?.();
    setTimeout(() => void this.tick(), 5_000).unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** no indexer can be searched right now: since when, else undefined */
  down(): { since: number } | undefined {
    return this.since ? { since: this.since } : undefined;
  }

  tick(): Promise<ProwlarrKeeperRun> {
    return (this.running ??= this.pass()
      .catch((e): ProwlarrKeeperRun => ({ paused: [], cleared: [], failed: [String((e as Error)?.message ?? e).slice(0, 120)] }))
      .finally(() => (this.running = undefined)));
  }

  private async pass(): Promise<ProwlarrKeeperRun> {
    const out: ProwlarrKeeperRun = { paused: [], cleared: [], failed: [] };
    const p = this.d.endpoint();
    if (!p) {
      this.since = 0;
      return out;
    }
    const [list, status] = await Promise.all([this.read<Indexer>(p, '/api/v1/indexer'), this.read<Status>(p, '/api/v1/indexerstatus')]);
    if (!list || !status) {
      // Prowlarr itself doesn't answer: once is a restart, twice is down
      if (++this.misses >= 2) this.since ||= this.now();
      return out;
    }
    this.misses = 0;
    const on = list.filter((x): x is Indexer & { id: number } => typeof x?.id === 'number' && x.enable !== false && (x.protocol ?? 'usenet') === 'usenet');
    const off = new Set(status.filter((s) => Date.parse(s?.disabledTill ?? '') > this.now()).map((s) => s.indexerId));
    const paused = on.filter((x) => off.has(x.id));
    for (const id of [...this.tries.keys()]) if (!paused.some((x) => x.id === id)) this.tries.delete(id);
    const all = paused.length > 0 && paused.length === on.length;
    const wasDown = this.since > 0;
    if (all) this.since ||= this.now();
    out.paused = paused.map((x) => name(x));
    await Promise.all(paused.map(async (ix) => {
      const t = this.tries.get(ix.id) ?? { n: 0, next: 0, refused: false };
      if (t.refused || this.now() < t.next) return;
      const why = await this.test(p, ix);
      if (why === undefined) {
        this.tries.delete(ix.id);
        out.cleared.push(name(ix));
        return;
      }
      out.failed.push(`${name(ix)}: ${why}`);
      const refused = !neverReached(why);
      const gap = GAPS_MS[Math.min(t.n, GAPS_MS.length - 1)]!;
      this.tries.set(ix.id, { n: t.n + 1, refused, next: this.now() + (all || t.n < GAPS_MS.length ? gap : LONE_GAP_MS) });
    }));
    if (!all || out.cleared.length) this.since = 0;
    if (out.cleared.length || out.failed.length) this.d.log?.('prowlarr keeper', { ...out });
    // (a pause that ran out by itself counts too: Sonarr and Radarr may still hold theirs)
    if (out.cleared.length || (wasDown && !this.since)) await Promise.resolve(this.d.onBack?.(out.cleared)).catch(() => undefined);
    return out;
  }

  /** Prowlarr's own test of the indexer as it is saved: undefined when it passed, else Prowlarr's reason */
  private async test(p: { url: string; key: string }, ix: Indexer): Promise<string | undefined> {
    let why: string;
    try {
      const r = await this.ask(p, '/api/v1/indexer/test', TEST_MS, ix);
      const body = await r.text().catch(() => '');
      if (r.ok) why = '';
      else why = reason(body) || `Prowlarr answered ${r.status}`;
    } catch {
      why = 'timed out';
    }
    // only a test that reached the indexer counts against its daily searches
    if (!why || !neverReached(why)) (this.d.budget ?? sharedIndexerBudget()).take('keeper');
    return why ? why.slice(0, 160) : undefined;
  }

  private async read<T>(p: { url: string; key: string }, path: string): Promise<T[] | undefined> {
    try {
      const r = await this.ask(p, path, READ_MS);
      const j = (r.ok ? await r.json() : (await r.body?.cancel(), undefined)) as unknown;
      return Array.isArray(j) ? (j as T[]) : undefined;
    } catch {
      return undefined;
    }
  }

  private ask(p: { url: string; key: string }, path: string, ms: number, body?: unknown): Promise<Response> {
    return (this.d.fetchImpl ?? fetch)(`${p.url.replace(/\/+$/, '')}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Api-Key': p.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(ms),
    });
  }
}

const name = (x: Indexer) => String(x.name ?? 'Indexer').slice(0, 40);

/** Prowlarr's words, without a key that an address in them may carry */
function reason(body: string): string {
  try {
    const j = JSON.parse(body) as Array<{ errorMessage?: string }> | { message?: string };
    const s = Array.isArray(j) ? j.map((x) => x?.errorMessage).filter(Boolean).join('; ') : (j?.message ?? '');
    return s.replace(/(api_?key|token)=[^&\s"']+/gi, '$1=‹key›');
  } catch {
    return '';
  }
}

// The tile keeper: once a day it reads the evidence and changes tiles on its own, only when the evidence holds over several days
// (shared/catalog/tile-scout.ts has the rules and the reasons). State lives in the state DB (kv 'tiles'), so a restart neither forgets a
// streak nor counts the same day twice. Every change is in the audit log and in Settings › Tiles, where it can be undone.
import { BRANDS, allBrands, retiredTiles, setAddedTiles } from '../../../shared/catalog/brands';
import { collectionById } from '../../../shared/catalog/collections';
import { ENTITIES, ownersUp } from '../../../shared/catalog/owners';
import type { ServiceId } from '../../../shared/catalog/services';
import { ADD_CONFIRM, advanceStreaks, confirmed, coreName, isKnownName, knownNames, RETIRE_CONFIRM, scoutTiles, type AddedTile, type OwnerDrift, type ScoutCount, type TileLogEntry, type TileState, type ScoutProvider, type Streak, type TileSuggestion } from '../../../shared/catalog/tile-scout';
import type { AuditSink } from '../state';

export type { OwnerDrift, TileLogEntry, TileState };

interface KvStore {
  kvAll(ns: string): { key: string; value: string; at: number }[];
  kvPut(ns: string, key: string, value: string, at?: number): void;
}

interface Raw { [k: string]: unknown }
interface TmdbLike {
  raw(path: string, q: Record<string, string | number | undefined>): Promise<Raw | null>;
  watchProviders(kind: 'movie' | 'tv', region: string): Promise<{ id: number; name: string; logoPath?: string; displayPriority?: number }[]>;
}

export interface TileKeeperDeps {
  store: KvStore;
  audit?: AuditSink;
  /** null when this install has no TMDB token: retiring still works, new tiles are not looked for */
  tmdb: () => TmdbLike | null;
  /** a collection row's title count; throws / rejects when it could not be read */
  rowCount: (id: string) => Promise<number>;
  /** the services that resolve to a TMDB provider here; null = unknown */
  services: () => Promise<ReadonlySet<ServiceId> | null>;
  /** a catalog company name → TMDB id (cached by the collections service) */
  companyId: (name: string) => Promise<number | null>;
  region: string;
  now?: () => number;
}

const NS = 'tiles';
const LOG_MAX = 60;
const DAY = 86_400_000;

export class TileKeeper {
  private s: TileState & { addStreaks: Record<string, Streak>; retireStreaks: Record<string, Streak>; pins: Record<string, 'keep' | 'block'> };
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private d: TileKeeperDeps) {
    const kv = new Map(d.store.kvAll(NS).map((r) => [r.key, r.value]));
    const read = <T>(k: string, dflt: T): T => {
      try {
        return kv.has(k) ? (JSON.parse(kv.get(k)!) as T) : dflt;
      } catch {
        return dflt;
      }
    };
    this.s = { added: read('added', []), retired: read('retired', []), log: read('log', []), drift: read('drift', []), lastCheck: read<number | undefined>('lastCheck', undefined), addStreaks: read('addStreaks', {}), retireStreaks: read('retireStreaks', {}), pins: read('pins', {}) };
    setAddedTiles(this.s.added);
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private save(): void {
    for (const k of ['added', 'retired', 'log', 'drift', 'lastCheck', 'addStreaks', 'retireStreaks', 'pins'] as const) this.d.store.kvPut(NS, k, JSON.stringify(this.s[k] ?? null), this.now());
  }

  state(): TileState {
    return { added: this.s.added, retired: this.retired(), log: this.s.log, drift: this.s.drift, lastCheck: this.s.lastCheck };
  }

  added(): AddedTile[] {
    return this.s.added;
  }

  /** retired tiles, minus any a person kept */
  retired(): string[] {
    return this.s.retired.filter((id) => this.s.pins[id] !== 'keep');
  }

  private logIt(e: Omit<TileLogEntry, 'at'>): void {
    this.s.log = [{ at: this.now(), ...e }, ...this.s.log].slice(0, LOG_MAX);
    this.d.audit?.add({ actor: 'tile-keeper', actorName: 'Tile keeper', action: `tile.${e.action}`, target: e.id, detail: { label: e.label, why: e.why } });
  }

  /** daily, first run a few minutes after start */
  start(firstMs = 5 * 60_000, everyMs = DAY): void {
    const tick = () => {
      void this.check().catch((err) => console.warn('[tile-keeper]', String(err)));
      this.timer = setTimeout(tick, everyMs);
      (this.timer as { unref?: () => void }).unref?.();
    };
    this.timer = setTimeout(tick, firstMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  /** one check (runs once at a time) */
  check(): Promise<void> {
    if (!this.running) this.running = this.run().finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<void> {
    const now = this.now();
    await this.checkRetired(now);
    await this.checkNew(now).catch((err) => console.warn('[tile-keeper] new tiles', String(err)));
    await this.checkOwners().catch(() => undefined);
    this.s.lastCheck = now;
    this.save();
  }

  // ---------- retiring (and coming back) ----------

  private async checkRetired(now: number): Promise<void> {
    const ids = [...new Set(allBrands().filter((b) => !b.service).flatMap((b) => b.collections))];
    const rows: Record<string, number | null> = {};
    for (let i = 0; i < ids.length; i += 4) {
      await Promise.all(ids.slice(i, i + 4).map(async (id) => {
        try {
          rows[id] = await this.d.rowCount(id);
        } catch {
          rows[id] = null; // unknown: never a vote for empty
        }
      }));
    }
    const services = await this.d.services().catch(() => null);
    const r = retiredTiles({ rows, services });
    this.s.retireStreaks = advanceStreaks(this.s.retireStreaks, r.retired, now, r.pending);
    const label = (id: string) => allBrands().find((b) => b.id === id)?.label ?? id;
    const was = new Set(this.s.retired);
    const next = new Set<string>();
    for (const id of was) if (r.pending.includes(id) || r.retired.includes(id)) next.add(id); // unknown keeps the old answer
    for (const id of r.retired) if (confirmed(this.s.retireStreaks[id], RETIRE_CONFIRM)) next.add(id);
    for (const id of next) if (!was.has(id) && this.s.pins[id] !== 'keep') this.logIt({ action: 'retired', id, label: label(id), why: `no titles on ${this.s.retireStreaks[id]?.n ?? RETIRE_CONFIRM.checks} checks` });
    for (const id of was) if (!next.has(id)) {
      this.logIt({ action: 'back', id, label: label(id), why: 'titles again' });
      if (this.s.pins[id] === 'keep') delete this.s.pins[id];
    }
    this.s.retired = [...next];
  }

  // ---------- new tiles ----------

  private async checkNew(now: number): Promise<void> {
    const tm = this.d.tmdb();
    if (!tm) return;
    let found: TileSuggestion[];
    try {
      found = await this.scout(tm, now);
    } catch (err) {
      // the readings failed: every running streak is unknown, kept as it is
      this.s.addStreaks = advanceStreaks(this.s.addStreaks, [], now, Object.keys(this.s.addStreaks));
      throw err;
    }
    this.s.addStreaks = advanceStreaks(this.s.addStreaks, found.map((f) => f.id), now);
    // at most one new tile a day (the biggest confirmed one): a mistake in the rules can never flood the shelf
    const f = found.find((x) => confirmed(this.s.addStreaks[x.id], ADD_CONFIRM) && this.s.pins[x.id] !== 'block' && !this.s.added.some((t) => t.id === x.id));
    if (f) {
      this.s.added = [...this.s.added, { id: f.id, label: f.label, kind: f.kind, tmdbId: f.tmdbId, ...(f.logo ? { logo: f.logo } : {}), at: now }];
      this.logIt({ action: 'added', id: f.id, label: f.label, why: f.kind === 'service' ? `${f.count} titles on TMDB` : `on ${f.count} popular titles` });
    }
    setAddedTiles(this.s.added);
  }

  private async scout(tm: TmdbLike, now: number): Promise<TileSuggestion[]> {
    const since = new Date(now - 3 * 365 * DAY).toISOString().slice(0, 10);
    const sample: { kind: 'movie' | 'tv'; id: number }[] = [];
    for (const kind of ['movie', 'tv'] as const) {
      for (let page = 1; page <= 8; page++) {
        const j = await tm.raw(`/discover/${kind}`, { sort_by: 'popularity.desc', 'vote_count.gte': 50, [kind === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte']: since, include_adult: 'false', page });
        if (!j) throw new Error('discover failed');
        for (const r of (j.results as Raw[]) ?? []) if (typeof r.id === 'number') sample.push({ kind, id: r.id });
      }
    }
    if (sample.length < 100) throw new Error(`thin sample (${sample.length})`);
    const companies = new Map<number, ScoutCount>();
    const networks = new Map<number, ScoutCount>();
    const tally = (m: Map<number, ScoutCount>, x: Raw) => {
      const id = Number(x.id);
      if (!(id > 0)) return;
      const c = m.get(id) ?? { id, name: String(x.name ?? ''), logo: (x.logo_path as string | null) ?? null, count: 0 };
      c.count++;
      m.set(id, c);
    };
    let read = 0;
    for (let i = 0; i < sample.length; i += 8) {
      const got = await Promise.all(sample.slice(i, i + 8).map((t) => tm.raw(`/${t.kind}/${t.id}`, { language: 'en-US' }).catch(() => null)));
      for (const g of got) {
        if (!g) continue;
        read++;
        for (const c of (g.production_companies as Raw[]) ?? []) tally(companies, c);
        for (const n of (g.networks as Raw[]) ?? []) tally(networks, n);
      }
    }
    // most of the details failed: not a reading to act on
    if (read < sample.length * 0.9) throw new Error(`details read ${read}/${sample.length}`);
    const pm = new Map<number, ScoutProvider>();
    for (const kind of ['movie', 'tv'] as const) for (const p of await tm.watchProviders(kind, this.d.region)) {
      const prev = pm.get(p.id);
      const pr = p.displayPriority ?? 999;
      if (!prev || pr < prev.priority) pm.set(p.id, { id: p.id, name: p.name, logo: p.logoPath ?? null, priority: pr });
    }
    const known = knownNames();
    const providers = [...pm.values()].filter((p) => p.priority <= 20 && !isKnownName(p.name, known));
    for (const p of providers) {
      let titles = 0;
      for (const kind of ['movie', 'tv'] as const) {
        const j = await tm.raw(`/discover/${kind}`, { with_watch_providers: p.id, watch_region: this.d.region, page: 1 });
        titles += Number(j?.total_results ?? 0);
      }
      p.titles = titles;
    }
    const knownCompanyIds = new Set<number>();
    for (const e of ENTITIES) for (const ref of e.companies ?? []) for (const alias of ref.split('|')) {
      const a = alias.trim();
      if (/^#\d+$/.test(a)) knownCompanyIds.add(Number(a.slice(1)));
      else {
        const id = await this.d.companyId(a).catch(() => null);
        if (typeof id === 'number') knownCompanyIds.add(id);
      }
    }
    const knownNetworkIds = new Set<number>(BRANDS.filter((b) => b.tmdb?.kind === 'network').map((b) => b.tmdb!.id));
    for (const t of this.s.added) (t.kind === 'network' ? knownNetworkIds : knownCompanyIds).add(t.tmdbId);
    const dismissed = new Set(Object.entries(this.s.pins).filter(([, v]) => v === 'block').map(([k]) => k));
    return scoutTiles({ companies: [...companies.values()], networks: [...networks.values()], providers, knownCompanyIds, knownNetworkIds, added: this.s.added, dismissed });
  }

  // ---------- owners: flagged, never applied ----------

  private async checkOwners(): Promise<void> {
    const tm = this.d.tmdb();
    if (!tm) return;
    const drift: OwnerDrift[] = [];
    const today = new Date(this.now());
    for (const e of ENTITIES) {
      const ref = e.companies?.map((c) => c.split('|')[0]!.trim()).find((c) => /^#\d+$/.test(c));
      if (!ref) continue;
      const j = await tm.raw(`/company/${ref.slice(1)}`, {}).catch(() => null);
      const parent = (j?.parent_company as Raw | null | undefined)?.name;
      if (typeof parent !== 'string' || !parent.trim()) continue;
      const chain = [e.id, ...ownersUp(e.id, today)].map((id) => ENTITIES.find((x) => x.id === id)!);
      const names = chain.flatMap((x) => [x.name, ...(x.aka ?? []), ...(x.companies ?? []).flatMap((c) => c.split('|'))]).map((n) => n.replace(/^#\d+$/, '')).filter(Boolean);
      if (!isKnownName(parent, knownNamesOf(names)) && !isKnownName(e.name, knownNamesOf([parent]))) drift.push({ id: e.id, label: e.name, catalog: chain[1]?.name ?? 'independent', tmdb: parent });
    }
    this.s.drift = drift;
  }

  /** Settings › Tiles: undo one automatic change (an added tile is removed and never re-added; a retired one is kept on the shelf) */
  undo(id: string): boolean {
    const add = this.s.added.find((t) => t.id === id);
    if (add) {
      this.s.added = this.s.added.filter((t) => t.id !== id);
      this.s.pins[id] = 'block';
      delete this.s.addStreaks[id];
      setAddedTiles(this.s.added);
      this.logIt({ action: 'undone', id, label: add.label, why: 'removed by hand' });
      this.save();
      return true;
    }
    if (this.s.retired.includes(id)) {
      this.s.pins[id] = 'keep';
      this.logIt({ action: 'undone', id, label: allBrands().find((b) => b.id === id)?.label ?? id, why: 'kept by hand' });
      this.save();
      return true;
    }
    return false;
  }
}

const knownNamesOf = (names: string[]): string[] => [...new Set(names.map(coreName).filter((n) => n.length >= 2))];

/** a row's title count for the keeper: throws when the row could not be built (unknown, not empty) */
export const rowCountVia = (row: (id: string) => Promise<{ items: unknown[] } | null>) => async (id: string): Promise<number> => {
  if (!collectionById(id)) return 0;
  const r = await row(id);
  return r?.items.length ?? 0;
};

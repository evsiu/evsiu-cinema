// The tile keeper: once a day it reads the evidence and changes tiles on its own, only when the evidence holds over several days
// (shared/catalog/tile-scout.ts has the rules and the reasons). State lives in the state DB (kv 'tiles'), so a restart neither forgets a
// streak nor counts the same day twice. Every change is in the audit log and in Settings › Tiles, where it can be undone.
import { BRANDS, allBrands, retiredTiles, setAddedTiles } from '../../../shared/catalog/brands';
import { collectionById } from '../../../shared/catalog/collections';
import { ENTITIES, ownersUp } from '../../../shared/catalog/owners';
import { SERVICES, type ServiceId } from '../../../shared/catalog/services';
import { ADD_CONFIRM, advanceStreaks, BIG_SERVICE, confirmed, coreName, isKnownName, maybeService, namedAfter, ORIGINALS_YEARS, RETIRE_CONFIRM, serviceKey, tileIdFor, type AddedTile, type OwnerDrift, type Streak, type TileLogEntry, type TileState } from '../../../shared/catalog/tile-scout';
import type { AuditSink } from '../state';

export type { OwnerDrift, TileLogEntry, TileState };

interface KvStore {
  kvAll(ns: string): { key: string; value: string; at: number }[];
  kvPut(ns: string, key: string, value: string, at?: number): void;
}

interface Raw { [k: string]: unknown }
interface TmdbLike {
  raw(path: string, q: Record<string, string | number | undefined>): Promise<Raw | null>;
  watchProviders(kind: 'movie' | 'tv', region: string): Promise<{ id: number; name: string }[]>;
}

export interface TileKeeperDeps {
  store: KvStore;
  audit?: AuditSink;
  /** null when this install has no TMDB token: empty tiles still retire, new or shrunken services are not looked for */
  tmdb: () => TmdbLike | null;
  /** a collection row's title count; throws / rejects when it could not be read */
  rowCount: (id: string) => Promise<number>;
  /** the services that resolve to TMDB providers here, with those providers' ids; null = unknown */
  services: () => Promise<ReadonlyMap<ServiceId, readonly number[]> | null>;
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
    // 'services' and 'changes', not the old 'added' and 'log': before 21 Dec 2026 those took in small tiles (JustWatch, fuboTV, Japanese
    // broadcasters), which are dropped
    this.s = { added: read('services', []), addStreaks: read('bigStreaks', {}), retired: read('retired', []), log: read('changes', []), drift: read('drift', []), lastCheck: read<number | undefined>('lastCheck', undefined), retireStreaks: read('retireStreaks', {}), pins: read('pins', {}) };
    setAddedTiles(this.s.added);
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private save(): void {
    const { added, log, addStreaks, retired, drift, lastCheck, retireStreaks, pins } = this.s;
    for (const [k, v] of Object.entries({ services: added, changes: log, bigStreaks: addStreaks, retired, drift, lastCheck, retireStreaks, pins })) this.d.store.kvPut(NS, k, JSON.stringify(v ?? null), this.now());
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
    const originals = await this.shelfOriginals(services);
    const r = retiredTiles({ rows, services: services && new Set(services.keys()), originals });
    this.s.retireStreaks = advanceStreaks(this.s.retireStreaks, r.retired, now, r.pending);
    const label = (id: string) => allBrands().find((b) => b.id === id)?.label ?? id;
    const was = new Set(this.s.retired);
    const next = new Set<string>();
    for (const id of was) if (r.pending.includes(id) || r.retired.includes(id)) next.add(id); // unknown keeps the old answer
    for (const id of r.retired) if (confirmed(this.s.retireStreaks[id], RETIRE_CONFIRM)) next.add(id);
    for (const id of next) if (!was.has(id) && this.s.pins[id] !== 'keep') this.logIt({ action: 'retired', id, label: label(id), why: (originals?.[id] ?? Infinity) < BIG_SERVICE.keepOriginals ? `only ${originals![id]} recent originals` : `no titles on ${this.s.retireStreaks[id]?.n ?? RETIRE_CONFIRM.checks} checks` });
    for (const id of was) if (!next.has(id)) {
      this.logIt({ action: 'back', id, label: label(id), why: 'back to normal' });
      if (this.s.pins[id] === 'keep') delete this.s.pins[id];
    }
    this.s.retired = [...next];
  }

  // ---------- how big a service is ----------

  /**
   * A service's own recent series, and the network TMDB files them under. The networks are read off the recent series to watch on it and
   * matched by name: its own ("Peacock"), and the channel it is named after ("HBO" for HBO Max: TMDB files most of its series there).
   * null = no network of its own there.
   */
  private async originalsOf(tm: TmdbLike, providers: readonly number[], keys: ReadonlySet<string>): Promise<{ originals: number; name: string; logo?: string } | null> {
    const recent = { 'vote_count.gte': 50, 'first_air_date.gte': new Date(this.now() - ORIGINALS_YEARS * 365.25 * DAY).toISOString().slice(0, 10) };
    let own: { name: string; logo?: string } | null = null;
    const nets = new Set<number>();
    for (let page = 1, pages = 1; page <= Math.min(pages, 3); page++) {
      const j = await tm.raw('/discover/tv', { ...recent, with_watch_providers: providers.join('|'), watch_region: this.d.region, with_watch_monetization_types: STREAM, sort_by: 'popularity.desc', page });
      if (total(j) < BIG_SERVICE.keepOriginals) return { originals: total(j), name: '' }; // everything on it is fewer than that
      pages = Number(j?.total_pages ?? 1);
      const ids = ((j?.results as Raw[]) ?? []).map((r) => Number(r.id));
      for (let i = 0; i < ids.length; i += 7) {
        for (const g of await Promise.all(ids.slice(i, i + 7).map((id) => tm.raw(`/tv/${id}`, { language: 'en-US' })))) for (const n of (g?.networks as Raw[]) ?? []) {
          // a foreign broadcaster can share the name (Japan's TBS and NBC): a streaming service has no country, or this one
          if (n.origin_country && n.origin_country !== this.d.region) continue;
          const key = serviceKey(String(n.name ?? ''));
          if (keys.has(key)) own ??= { name: String(n.name).trim(), ...(typeof n.logo_path === 'string' ? { logo: n.logo_path } : {}) };
          if (keys.has(key) || [...keys].some((k) => namedAfter(k, key))) nets.add(Number(n.id));
        }
      }
    }
    if (!own) return null;
    return { originals: total(await tm.raw('/discover/tv', { ...recent, with_networks: [...nets].join('|') })), ...own };
  }

  /** recent originals of every service on the shelf (null = could not be read, or no network of its own was found) */
  private async shelfOriginals(services: ReadonlyMap<ServiceId, readonly number[]> | null): Promise<Record<string, number | null> | undefined> {
    const tm = this.d.tmdb();
    if (!tm) return undefined;
    const out: Record<string, number | null> = {};
    const read = async (id: string, providers: readonly number[] | undefined, names: readonly string[]) => {
      try {
        out[id] = providers?.length ? (await this.originalsOf(tm, providers, new Set(names.map(serviceKey))))?.originals ?? null : null;
      } catch {
        out[id] = null;
      }
    };
    for (const b of BRANDS) if (b.service) await read(b.id, services?.get(b.service), [b.label, ...SERVICES.find((s) => s.id === b.service)!.names.flat()]);
    for (const t of this.s.added) await read(t.id, [t.tmdbId], [t.label]);
    return out;
  }

  // ---------- new big services ----------

  private async checkNew(now: number): Promise<void> {
    const tm = this.d.tmdb();
    if (!tm) return;
    let found: (AddedTile & { originals: number })[];
    try {
      found = await this.scout(tm, now);
    } catch (err) {
      // the readings failed: every running streak is unknown, kept as it is
      this.s.addStreaks = advanceStreaks(this.s.addStreaks, [], now, Object.keys(this.s.addStreaks));
      throw err;
    }
    this.s.addStreaks = advanceStreaks(this.s.addStreaks, found.map((f) => f.id), now);
    // at most one new tile a day (the biggest confirmed one): a mistake in the rules can never flood the shelf
    const f = found.sort((a, b) => b.originals - a.originals).find((x) => confirmed(this.s.addStreaks[x.id], ADD_CONFIRM));
    if (!f) return;
    const { originals, ...tile } = f;
    this.s.added = [...this.s.added, tile];
    setAddedTiles(this.s.added);
    this.logIt({ action: 'added', id: f.id, label: f.label, why: `${originals} recent originals` });
  }

  /** the big services (BIG_SERVICE) the shelf does not have */
  private async scout(tm: TmdbLike, now: number): Promise<(AddedTile & { originals: number })[]> {
    // by service: one with several plans ("Premium", "Essential") is one candidate, under its lowest provider id
    const known = new Set([...allBrands().map((b) => b.label), ...SERVICES.flatMap((s) => [s.label, ...s.names.flat()])].map(serviceKey));
    const byKey = new Map<string, { id: number; name: string }>();
    let listed = 0;
    for (const kind of ['movie', 'tv'] as const) for (const p of await tm.watchProviders(kind, this.d.region)) {
      listed++;
      const k = serviceKey(p.name);
      if (!k || known.has(k) || !maybeService(p.name) || this.s.pins[tileIdFor(p.id)] === 'block') continue;
      if (p.id < (byKey.get(k)?.id ?? Infinity)) byKey.set(k, p);
    }
    if (!listed) throw new Error('empty provider list');
    const out: (AddedTile & { originals: number })[] = [];
    const list = [...byKey];
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async ([key, p]) => {
        const q = { with_watch_providers: p.id, watch_region: this.d.region, with_watch_monetization_types: STREAM };
        const titles = total(await tm.raw('/discover/movie', { ...q, 'vote_count.gte': 100 })) + total(await tm.raw('/discover/tv', { ...q, 'vote_count.gte': 50 }));
        if (titles < BIG_SERVICE.titles) return;
        const n = await this.originalsOf(tm, [p.id], new Set([key]));
        // a tile is its logo: none, no tile
        if (n?.logo && n.originals >= BIG_SERVICE.originals) out.push({ id: tileIdFor(p.id), label: n.name, tmdbId: p.id, logo: n.logo, at: now, originals: n.originals });
      }));
    }
    return out;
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

  /** Settings › Tiles: undo one automatic change (an added tile is removed and never re-added; a retired one is kept) */
  undo(id: string): boolean {
    // a retired tile first: an added service that had shrunk is kept, not removed
    if (this.s.retired.includes(id)) {
      this.s.pins[id] = 'keep';
      this.logIt({ action: 'undone', id, label: allBrands().find((b) => b.id === id)?.label ?? id, why: 'kept by hand' });
      this.save();
      return true;
    }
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
    return false;
  }
}

/** to watch with the service itself, not to rent or buy */
const STREAM = 'flatrate|free|ads';
/** a finished discover answer's title count; anything else is a failed read */
const total = (j: Raw | null): number => {
  if (typeof j?.total_results !== 'number') throw new Error('discover failed');
  return j.total_results;
};

const knownNamesOf = (names: string[]): string[] => [...new Set(names.map(coreName).filter((n) => n.length >= 2))];

/** a row's title count for the keeper: throws when the row could not be built (unknown, not empty) */
export const rowCountVia = (row: (id: string) => Promise<{ items: unknown[] } | null>) => async (id: string): Promise<number> => {
  if (!collectionById(id)) return 0;
  const r = await row(id);
  return r?.items.length ?? 0;
};

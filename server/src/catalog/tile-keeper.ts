// The tile keeper: once a day it reads the evidence and changes tiles on its own, only when the evidence holds over several days
// (shared/catalog/tile-scout.ts has the rules and the reasons). State lives in the state DB (kv 'tiles'), so a restart neither forgets a
// streak nor counts the same day twice. Every change is in the audit log and in Settings › Tiles, where it can be undone.
import { BRANDS, retiredTiles } from '../../../shared/catalog/brands';
import { collectionById } from '../../../shared/catalog/collections';
import { ENTITIES, ownersUp } from '../../../shared/catalog/owners';
import type { ServiceId } from '../../../shared/catalog/services';
import { advanceStreaks, confirmed, coreName, isKnownName, RETIRE_CONFIRM, type OwnerDrift, type Streak, type TileLogEntry, type TileState } from '../../../shared/catalog/tile-scout';
import type { AuditSink } from '../state';

export type { OwnerDrift, TileLogEntry, TileState };

interface KvStore {
  kvAll(ns: string): { key: string; value: string; at: number }[];
  kvPut(ns: string, key: string, value: string, at?: number): void;
}

interface Raw { [k: string]: unknown }
interface TmdbLike {
  raw(path: string, q: Record<string, string | number | undefined>): Promise<Raw | null>;
}

export interface TileKeeperDeps {
  store: KvStore;
  audit?: AuditSink;
  /** null when this install has no TMDB token: retiring still works, owners are not checked */
  tmdb: () => TmdbLike | null;
  /** a collection row's title count; throws / rejects when it could not be read */
  rowCount: (id: string) => Promise<number>;
  /** the services that resolve to a TMDB provider here; null = unknown */
  services: () => Promise<ReadonlySet<ServiceId> | null>;
  now?: () => number;
}

const NS = 'tiles';
const LOG_MAX = 60;
const DAY = 86_400_000;

export class TileKeeper {
  private s: TileState & { retireStreaks: Record<string, Streak>; pins: Record<string, 'keep'> };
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
    // state from before 21 Dec 2026 may hold tiles the server had added (co-…, nw-…, sv-…): not read, and gone from the log
    this.s = { retired: read('retired', []), log: read<TileLogEntry[]>('log', []).filter((e) => BRANDS.some((b) => b.id === e.id)), drift: read('drift', []), lastCheck: read<number | undefined>('lastCheck', undefined), retireStreaks: read('retireStreaks', {}), pins: read('pins', {}) };
  }

  private now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  private save(): void {
    for (const k of ['retired', 'log', 'drift', 'lastCheck', 'retireStreaks', 'pins'] as const) this.d.store.kvPut(NS, k, JSON.stringify(this.s[k] ?? null), this.now());
  }

  state(): TileState {
    return { retired: this.retired(), log: this.s.log, drift: this.s.drift, lastCheck: this.s.lastCheck };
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
    await this.checkOwners().catch(() => undefined);
    this.s.lastCheck = now;
    this.save();
  }

  // ---------- retiring (and coming back) ----------

  private async checkRetired(now: number): Promise<void> {
    const ids = [...new Set(BRANDS.filter((b) => !b.service).flatMap((b) => b.collections))];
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
    const label = (id: string) => BRANDS.find((b) => b.id === id)?.label ?? id;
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

  /** Settings › Tiles: undo one automatic change (a retired tile is kept) */
  undo(id: string): boolean {
    if (this.s.retired.includes(id)) {
      this.s.pins[id] = 'keep';
      this.logIt({ action: 'undone', id, label: BRANDS.find((b) => b.id === id)?.label ?? id, why: 'kept by hand' });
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

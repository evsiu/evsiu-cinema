// Known-good / known-bad release ledger (docs/notes/prepare-pipeline-2026-11-05.md, "ledger").
//
// proven.ts remembers LIBRARY files that were confirmed working (a rewatch is instant). Nothing remembered which RELEASE worked for an
// episode / movie once it left the library (test cleanup, janitor, Maintainerr), so a re-request walked the same dead releases again.
// This ledger is that memory, in the state DB (kv 'release-ledger'), keyed by TMDB id (stable when Sonarr / Radarr are wiped) + item:
//   good   per item     the release that imported (Sonarr / Radarr history, the post-import verifier, the proven record). Kept RELEASE_LEDGER_GOOD_DAYS
//                       (120); dropped the moment that release shows up blocklisted or fails verification.
//   bad    per release  a release that failed (history downloadFailed / blocklist). Expires after RELEASE_LEDGER_BAD_DAYS (10): takedowns and
//                       retention change.
//   group reputation    derived: a group that imported fine for other items of the same series is "trusted" (tried first inside the best
//                       quality tier), one with bad entries for >= 2 items is "distrusted" (skipped by the pre-filter, ledger-wide, for the bad TTL).
// RELEASE_LEDGER=off disables reads, writes and the pre-filter's use of it. Nothing here chooses a quality: it only orders / skips releases
// the arr's own decision engine already approved.
import { IMPORT_REPAIR_SINCE } from '../usenet/rar-set';
import { releaseGroupOf } from './release-prefilter';
import { envNumber, envOff } from '../envparse';

export interface LedgerStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
  remove?(key: string): void;
}

export interface LedgerConfig {
  enabled: boolean;
  goodMs: number;
  badMs: number;
  max: number;
}

export function ledgerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LedgerConfig {
  const m = (env.RELEASE_LEDGER ?? 'on').toLowerCase();
  return { enabled: !envOff(m), goodMs: envNumber(env.RELEASE_LEDGER_GOOD_DAYS, 120) * 86_400_000, badMs: envNumber(env.RELEASE_LEDGER_BAD_DAYS, 10) * 86_400_000, max: 3000 };
}

export interface GoodRelease {
  app: string;
  scope: string;
  item: string;
  title: string;
  group: string;
  size?: number;
  indexer?: string;
  at: number;
  /** a verifier pass / proven record backs it (not only "the arr imported it") */
  verified?: boolean;
  src: 'history' | 'verify' | 'proven';
}
export interface BadRelease {
  app: string;
  scope: string;
  item: string;
  title: string;
  group: string;
  at: number;
  src: 'history' | 'blocklist' | 'verify';
}

/** the part of a Sonarr / Radarr history row the ledger reads */
export interface LedgerHistoryRow {
  id?: number;
  episodeId?: number;
  eventType?: string | null;
  date?: string;
  sourceTitle?: string | null;
  downloadId?: string | null;
  data?: Record<string, string | null | undefined> | null;
}

export const itemKeyOf = (season?: number, episode?: number): string => (season === undefined || episode === undefined ? 'movie' : `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`);
const gk = (a: string, s: string, i: string) => `g|${a}|${s}|${i}`;
const bk = (a: string, s: string, t: string) => `b|${a}|${s}|${t.trim().toLowerCase().slice(0, 200)}`;

export class ReleaseLedger {
  private good = new Map<string, GoodRelease>();
  private bad = new Map<string, BadRelease>();
  counters = { good: 0, bad: 0, hits: 0 };

  constructor(readonly cfg: LedgerConfig, private store?: LedgerStore, private now: () => number = Date.now, private audit?: (action: string, target: string, detail: Record<string, unknown>) => void) {
    try {
      for (const r of store?.load() ?? []) {
        if (r.key.startsWith('g|')) { const v = JSON.parse(r.value) as GoodRelease; if (this.now() - v.at <= cfg.goodMs) this.good.set(r.key, v); }
        else if (r.key.startsWith('b|')) {
          const v = JSON.parse(r.value) as BadRelease;
          // failed before the app could repair copies AltMount misread (rar-set.ts): no evidence, forgotten
          if (v.at < IMPORT_REPAIR_SINCE) { try { store?.remove?.(r.key); } catch { /* ignore */ } continue; }
          if (this.now() - v.at <= cfg.badMs) this.bad.set(r.key, v);
        }
      }
    } catch { /* a damaged row is skipped */ }
  }

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  private persist(key: string, v: GoodRelease | BadRelease): void {
    try { this.store?.save(key, JSON.stringify(v), v.at); } catch { /* best effort */ }
    if (this.good.size + this.bad.size > this.cfg.max) {
      const all = [...this.good.entries(), ...this.bad.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, Math.ceil(this.cfg.max / 10));
      for (const [k] of all) { this.good.delete(k); this.bad.delete(k); try { this.store?.remove?.(k); } catch { /* ignore */ } }
    }
  }

  /** this release imported for this item */
  markGood(app: string, scope: string, item: string, title: string, o: { size?: number; indexer?: string; at?: number; verified?: boolean; src: GoodRelease['src'] }): void {
    if (!this.cfg.enabled || !title || !scope) return;
    if (this.isBad(app, scope, title)) return; // a failure on record wins until it expires
    const key = gk(app, scope, item);
    const prev = this.good.get(key);
    const sameRelease = prev?.title.toLowerCase() === title.toLowerCase();
    const v: GoodRelease = { app, scope, item, title, group: releaseGroupOf(title), size: o.size ?? (sameRelease ? prev?.size : undefined), indexer: o.indexer ?? (sameRelease ? prev?.indexer : undefined), at: Math.max(o.at ?? this.now(), sameRelease ? prev!.at : 0), verified: o.verified || (sameRelease && prev?.verified) || undefined, src: o.verified ? o.src : prev && sameRelease ? prev.src : o.src };
    if (sameRelease && prev && JSON.stringify(prev) === JSON.stringify(v)) return;
    this.good.set(key, v);
    this.counters.good++;
    this.persist(key, v);
    this.audit?.('release.ledger.good', title, { app, scope, item, src: o.src, verified: !!o.verified });
  }

  /** this release failed (arr history / blocklist / the verifier) */
  markBad(app: string, scope: string, item: string, title: string, src: BadRelease['src'], at = this.now()): void {
    if (!this.cfg.enabled || !title || !scope || this.now() - at > this.cfg.badMs || at < IMPORT_REPAIR_SINCE) return;
    const key = bk(app, scope, title + (item ? `` : ''));
    const prev = this.bad.get(key);
    // one row per release title and item: the same release failing for two items counts for both
    const ik = `${key}|${item}`;
    if (this.bad.get(ik)) return;
    void prev;
    const v: BadRelease = { app, scope, item, title, group: releaseGroupOf(title), at, src };
    this.bad.set(ik, v);
    this.counters.bad++;
    this.persist(ik, v);
    // a release on record as good that now fails is not good any more
    const g = this.good.get(gk(app, scope, item));
    if (g && g.title.toLowerCase() === title.toLowerCase()) { this.good.delete(gk(app, scope, item)); try { this.store?.remove?.(gk(app, scope, item)); } catch { /* ignore */ } }
    this.audit?.('release.ledger.bad', title, { app, scope, item, src });
  }

  isBad(app: string, scope: string, title: string): boolean {
    const t = this.now();
    const prefix = bk(app, scope, title);
    for (const [k, v] of this.bad) if (k.startsWith(prefix) && t - v.at <= this.cfg.badMs) return true;
    return false;
  }

  /** the release that imported for exactly this item, if one is on record and not known bad */
  goodFor(app: string, scope: string, item: string): GoodRelease | undefined {
    if (!this.cfg.enabled) return undefined;
    const g = this.good.get(gk(app, scope, item));
    if (!g || this.now() - g.at > this.cfg.goodMs || this.isBad(app, scope, g.title)) return undefined;
    return g;
  }

  /** groups that imported fine for at least one OTHER item of this series (or this very one), with how many items */
  trustedGroups(app: string, scope: string): Map<string, number> {
    const out = new Map<string, Set<string>>();
    if (!this.cfg.enabled) return new Map();
    for (const g of this.good.values()) {
      if (g.app !== app || g.scope !== scope || !g.group || this.now() - g.at > this.cfg.goodMs) continue;
      (out.get(g.group) ?? out.set(g.group, new Set()).get(g.group)!).add(g.item);
    }
    return new Map([...out].map(([k, v]) => [k, v.size]));
  }

  /** groups with bad entries for >= minItems distinct items of this series, inside the bad TTL */
  distrustedGroups(app: string, scope: string, minItems = 2): Set<string> {
    const items = new Map<string, Set<string>>();
    if (!this.cfg.enabled) return new Set();
    for (const b of this.bad.values()) {
      if (b.app !== app || b.scope !== scope || !b.group || this.now() - b.at > this.cfg.badMs) continue;
      (items.get(b.group) ?? items.set(b.group, new Set()).get(b.group)!).add(b.item);
    }
    const trusted = this.trustedGroups(app, scope);
    // a group that also imported fine for other items is flaky, not dead: the 24 h dead-group memory decides for it
    return new Set([...items].filter(([g, s]) => s.size >= minItems && !trusted.has(g)).map(([g]) => g));
  }

  /** is there anything on record for this series that the pre-filter could use? */
  hasReputation(app: string, scope: string): boolean {
    return this.cfg.enabled && (this.trustedGroups(app, scope).size > 0 || this.distrustedGroups(app, scope).size > 0);
  }

  /** feeds Sonarr / Radarr history rows: imported = good, downloadFailed = bad */
  ingestHistory(app: string, scope: string, rows: LedgerHistoryRow[], itemOf: (r: LedgerHistoryRow) => string | undefined): void {
    if (!this.cfg.enabled) return;
    const grabbed = new Map<string, LedgerHistoryRow>();
    for (const r of rows) if (/^grabbed$/i.test(String(r.eventType)) && r.downloadId) grabbed.set(r.downloadId, r);
    for (const r of rows) {
      const type = String(r.eventType ?? '');
      const title = r.sourceTitle ?? '';
      const at = Date.parse(r.date ?? '');
      if (!title || !Number.isFinite(at)) continue;
      const item = itemOf(r);
      if (!item) continue;
      if (/^downloadFailed$/i.test(type)) this.markBad(app, scope, item, title, 'history', at);
      else if (/^(downloadFolderImported|episodeFileImported|movieFileImported)$/i.test(type)) {
        const g = r.downloadId ? grabbed.get(r.downloadId) : undefined;
        const size = Number(g?.data?.size ?? r.data?.size);
        this.markGood(app, scope, item, title, { at, size: Number.isFinite(size) && size > 0 ? size : undefined, indexer: g?.data?.indexer ?? undefined, src: 'history' });
      }
    }
  }

  summary(): { good: number; bad: number } {
    return { good: this.good.size, bad: this.bad.size };
  }
}

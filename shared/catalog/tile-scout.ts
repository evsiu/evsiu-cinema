// Tiles change on their own (Edison, 12 Dec 2026: "it should all be automatic … right 100% of the time"). Every day the server checks for
// studios, TV networks and streaming services big enough to deserve a tile that the catalog (owners.ts / brands.ts) does not have, and for
// tiles whose pages have emptied. Nothing acts on one reading:
//  • ADD: a candidate must pass the size rules on ADD_CONFIRM.checks daily checks spanning ADD_CONFIRM.days days in a row, have a logo,
//    and match no house the catalog knows (by TMDB id or by name). A miss resets its count.
//  • RETIRE: a tile must be EMPTY (a finished read, never a failed or slow one) on RETIRE_CONFIRM.checks checks spanning RETIRE_CONFIRM.days
//    days. The first check that finds titles brings it back. Retiring only hides a tile; nothing is deleted.
//  • UNDO: every automatic change is logged and can be undone in Settings (an undone add is never re-added; an undone retire is kept).
//  • OWNERS: who owns what stays dated lines in owners.ts (each tested); a suspected change (TMDB's parent company disagrees) is listed in
//    Settings, never applied on its own.
// An added tile is a plain studio / network / service page with the house look and TMDB's own logo, standing on the shelf by itself.
//
// Pure: the BFF (server/src/catalog/tile-keeper.ts) gathers the readings and keeps the state; this decides.
import type { CollectionDef } from './collections';
import { ENTITIES } from './owners';
import { normName, SERVICES } from './services';

export type AddedKind = 'studio' | 'network' | 'service';

/** a tile added by a tap (kept on the server, served with /api/brands) */
export interface AddedTile {
  /** co-<TMDB company id>, nw-<TMDB network id>, sv-<TMDB provider id> */
  id: string;
  label: string;
  kind: AddedKind;
  tmdbId: number;
  /** TMDB logo file ("/abc.png") */
  logo?: string;
  at: number;
}

// ---------- what Settings › Tiles shows (GET /api/admin/tiles) ----------

export interface TileLogEntry {
  at: number;
  action: 'added' | 'retired' | 'back' | 'undone';
  id: string;
  label: string;
  /** why, in a few words ("on 41 popular titles", "no titles on 3 checks") */
  why?: string;
}

/** TMDB's parent company for a studio disagrees with the catalog's owners: listed for a person, never applied */
export interface OwnerDrift {
  id: string;
  label: string;
  catalog: string;
  tmdb: string;
}

export interface TileState {
  added: AddedTile[];
  retired: string[];
  log: TileLogEntry[];
  drift: OwnerDrift[];
  lastCheck?: number;
}

export interface TileSuggestion {
  id: string;
  label: string;
  kind: AddedKind;
  tmdbId: number;
  logo?: string;
  /** how big it is: titles among the popular sample (studios, networks) or TMDB's title count (services) */
  count: number;
}

export interface ScoutCount {
  id: number;
  name: string;
  logo?: string | null;
  /** popular recent titles it is on */
  count: number;
}

export interface ScoutProvider {
  id: number;
  name: string;
  logo?: string | null;
  /** TMDB's display priority in the region (lower = bigger) */
  priority: number;
  /** titles TMDB lists on it in the region (discover total), when read */
  titles?: number;
}

export const SCOUT_RULES = {
  /** a studio on at least this many of the ~320 most popular titles of the last three years */
  studioMin: 12,
  networkMin: 8,
  /** a service among TMDB's top providers in the region, with this many titles */
  servicePriorityMax: 20,
  serviceTitlesMin: 300,
  /** never more suggestions than this at once */
  max: 8,
} as const;

export const tileIdFor = (kind: AddedKind, tmdbId: number): string => `${kind === 'service' ? 'sv' : kind === 'network' ? 'nw' : 'co'}-${tmdbId}`;
export const parseTileId = (id: string): { kind: AddedKind; tmdbId: number } | undefined => {
  const m = /^(co|nw|sv)-(\d{1,9})$/.exec(id);
  if (!m) return undefined;
  return { kind: m[1] === 'sv' ? 'service' : m[1] === 'nw' ? 'network' : 'studio', tmdbId: Number(m[2]) };
};

// rent / buy stores, add-on channels and ad tiers are not services of their own
const NOT_A_SERVICE = /(channel|with ads|\bads\b|amazon video|google play|fandango|vudu|microsoft store|^youtube$|^apple tv$|apple tv store|spectrum|directv|xfinity|verizon|redbox|plex player|amazon prime video with ads|standard|basic|premium plus)/i;
// words that don't tell two companies apart ("Lionsgate Television" is Lionsgate)
const FILLER = /\b(the|pictures|picture|studios|studio|entertainment|films|film|productions|production|animation|animations|television|tv|channel|network|networks|media|group|company|co|inc|ltd|llc|corporation|corp|plus|international|worldwide|original|originals|presents)\b/g;
export const coreName = (s: string): string => normName(s).replace(FILLER, ' ').replace(/\s+/g, ' ').trim();

/** every name the catalog already knows (entities, their former / regional names, company aliases, services) */
export function knownNames(): string[] {
  const out = new Set<string>();
  const add = (s: string) => { const c = coreName(s.replace(/^#\d+$/, '')); if (c.length >= 2) out.add(c); };
  for (const e of ENTITIES) {
    add(e.name);
    for (const a of e.aka ?? []) add(a);
    for (const c of e.companies ?? []) for (const a of c.split('|')) add(a);
  }
  for (const s of SERVICES) { add(s.label); for (const g of s.names) for (const n of g) add(n); }
  return [...out];
}

/** a name the catalog covers: the same core name, or one that starts with a known house ("Amazon MGM Studios" is Amazon's) */
export function isKnownName(name: string, known: readonly string[] = knownNames()): boolean {
  const c = coreName(name);
  if (!c) return true;
  return known.some((k) => c === k || c.startsWith(`${k} `));
}

/**
 * The tiles worth adding, biggest first: not already in the catalog (by TMDB id or by name), not added, not dismissed, with a logo
 * (a tile is its logo), and big enough by the rules above.
 */
export function scoutTiles(input: {
  companies: readonly ScoutCount[];
  networks: readonly ScoutCount[];
  providers: readonly ScoutProvider[];
  /** TMDB ids the catalog's companies / brand networks already resolve to */
  knownCompanyIds: ReadonlySet<number>;
  knownNetworkIds: ReadonlySet<number>;
  added: readonly AddedTile[];
  dismissed: ReadonlySet<string>;
}, rules = SCOUT_RULES): TileSuggestion[] {
  const known = knownNames();
  const taken = new Set([...input.added.map((t) => t.id), ...input.dismissed]);
  const out: TileSuggestion[] = [];
  const take = (kind: AddedKind, c: { id: number; name: string; logo?: string | null }, count: number) => {
    const id = tileIdFor(kind, c.id);
    if (taken.has(id) || !c.logo || isKnownName(c.name, known)) return;
    taken.add(id);
    out.push({ id, label: c.name.trim(), kind, tmdbId: c.id, logo: c.logo, count });
  };
  for (const c of input.companies) if (c.count >= rules.studioMin && !input.knownCompanyIds.has(c.id)) take('studio', c, c.count);
  for (const n of input.networks) if (n.count >= rules.networkMin && !input.knownNetworkIds.has(n.id)) take('network', n, n.count);
  for (const p of input.providers) {
    if (p.priority > rules.servicePriorityMax || (p.titles ?? 0) < rules.serviceTitlesMin || NOT_A_SERVICE.test(p.name)) continue;
    take('service', p, p.titles ?? 0);
  }
  // the same house as a studio AND a network (or service): one suggestion, the biggest
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.count - a.count)
    .filter((s) => { const k = coreName(s.label); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, rules.max);
}

// ---------- confirmation over time ----------

export interface Streak {
  /** first and last check (ms) of an unbroken run of agreeing readings */
  first: number;
  last: number;
  /** checks in the run */
  n: number;
}

export const ADD_CONFIRM = { checks: 4, days: 3 } as const;
export const RETIRE_CONFIRM = { checks: 3, days: 2 } as const;
/** readings closer together than this count once (a restart, two checks in a row) */
export const CHECK_GAP_MS = 20 * 3600_000;
const DAY = 86_400_000;

/**
 * One check's readings folded into the running streaks: an id seen again (at least CHECK_GAP_MS after its last counted reading) adds one;
 * an id seen sooner keeps its count; an id NOT seen this time loses its streak (a single miss starts it over). `unknown` ids (their reading
 * failed) keep their streak as it is: neither a vote for nor against.
 */
export function advanceStreaks(prev: Readonly<Record<string, Streak>>, seen: Iterable<string>, now: number, unknown: Iterable<string> = []): Record<string, Streak> {
  const next: Record<string, Streak> = {};
  for (const id of unknown) if (prev[id]) next[id] = prev[id]!;
  for (const id of seen) {
    const p = prev[id];
    if (!p) next[id] = { first: now, last: now, n: 1 };
    else if (now - p.last >= CHECK_GAP_MS) next[id] = { first: p.first, last: now, n: p.n + 1 };
    else next[id] = p;
  }
  return next;
}

export const confirmed = (s: Streak | undefined, rule: { checks: number; days: number }): boolean => !!s && s.n >= rule.checks && s.last - s.first >= rule.days * DAY - CHECK_GAP_MS / 2;

/** an added tile's page: everything TMDB lists for that company / network / service, by popularity (films and series) */
export function addedCollection(t: Pick<AddedTile, 'id' | 'label' | 'kind' | 'tmdbId'>): CollectionDef {
  const base = { id: t.id, title: t.label, subtitle: t.label, group: 'studios' as const };
  const votes = { movie: 25, tv: 10 };
  if (t.kind === 'network') return { ...base, source: { tv: {}, networks: [t.tmdbId], votes } };
  if (t.kind === 'service') return { ...base, source: { movie: {}, tv: {}, providers: [t.tmdbId], votes } };
  return { ...base, source: { movie: {}, tv: {}, companies: [`#${t.tmdbId}`], votes } };
}

// Tiles that change on their own, and what Settings › Server › Tile changes shows. The shelf itself is a short, hand-picked list of the major
// services (brands.ts `major`): new tiles are never added automatically (Edison, 21 Dec 2026; TMDB's lists had put "JustWatch TV Free",
// fuboTV and Japanese broadcasters on Home). Nothing acts on one reading:
//  • RETIRE: a tile must be EMPTY (a finished read, never a failed or slow one) on RETIRE_CONFIRM.checks checks spanning RETIRE_CONFIRM.days
//    days. The first check that finds titles brings it back. Retiring only hides a tile; nothing is deleted.
//  • UNDO: every automatic change is logged and can be undone in Settings (an undone retire is kept).
//  • OWNERS: who owns what stays dated lines in owners.ts (each tested); a suspected change (TMDB's parent company disagrees) is listed in
//    Settings, never applied on its own.
//
// Pure: the BFF (server/src/catalog/tile-keeper.ts) gathers the readings and keeps the state; this decides.
import { ENTITIES } from './owners';
import { normName, SERVICES } from './services';

// ---------- what Settings › Tiles shows (GET /api/admin/tiles) ----------

export interface TileLogEntry {
  at: number;
  action: 'retired' | 'back' | 'undone';
  id: string;
  label: string;
  /** why, in a few words ("no titles on 3 checks") */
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
  retired: string[];
  log: TileLogEntry[];
  drift: OwnerDrift[];
  lastCheck?: number;
}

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

// ---------- confirmation over time ----------

export interface Streak {
  /** first and last check (ms) of an unbroken run of agreeing readings */
  first: number;
  last: number;
  /** checks in the run */
  n: number;
}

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

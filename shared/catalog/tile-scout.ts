// Tiles change on their own (Edison, 12 Dec 2026: "it should all be automatic … right 100% of the time"; 21 Dec: "we only want the big
// ones", smaller studios and services are for search). Every day the server looks for a BIG streaming service the shelf does not have, and
// for tiles that are gone or no longer big. What "big" means is BIG_SERVICE. Nothing acts on one reading:
//  • ADD: a service must be big on ADD_CONFIRM.checks daily checks spanning ADD_CONFIRM.days days in a row, and have a logo. A miss resets
//    its count. Studios, TV channels, stores and TV bundles never get a tile.
//  • RETIRE: a tile must be gone, empty, or a service that is no longer big (a finished read, never a failed or slow one) on
//    RETIRE_CONFIRM.checks checks spanning RETIRE_CONFIRM.days days. The first good check brings it back. Retiring only hides a tile.
//  • UNDO: every automatic change is logged and can be undone in Settings (an undone add is never re-added; an undone retire is kept).
//  • OWNERS: who owns what stays dated lines in owners.ts (each tested); a suspected change (TMDB's parent company disagrees) is listed in
//    Settings, never applied on its own.
//
// Pure: the BFF (server/src/catalog/tile-keeper.ts) gathers the readings and keeps the state; this decides.
import type { CollectionDef } from './collections';
import { ENTITIES } from './owners';
import { normName, SERVICES } from './services';

/** a service the server added (kept on the server, served with /api/brands) */
export interface AddedTile {
  /** sv-<TMDB provider id> */
  id: string;
  label: string;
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
  /** why, in a few words ("34 recent originals", "no titles on 3 checks") */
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

/**
 * What a big streaming service is: it has a catalogue people know AND makes its own series. Both numbers, live on TMDB (US, 21 Dec 2026):
 * recent originals were Netflix 549, Prime Video 108, Disney+ 90, Apple TV 80, Hulu 59, HBO Max 54, Peacock 33, Paramount+ 28; the next ones were AMC
 * and MGM+ 12, The CW 6, AMC+ 4, BritBox 2. fuboTV, Philo, JustWatch, YouTube TV, Pluto TV and the stores have none of their own.
 */
export const BIG_SERVICE = {
  /** films (100+ votes) and series (50+ votes) to stream on it in the region; keeps out channels' own apps (NBC 88, TBS 56) */
  titles: 150,
  /** its own series of the last ORIGINALS_YEARS years with 50+ votes */
  originals: 20,
  /** a tile already on the shelf leaves only well below the bar, so one never comes and goes */
  keepOriginals: 10,
} as const;
export const ORIGINALS_YEARS = 5;

export const tileIdFor = (providerId: number): string => `sv-${providerId}`;
export const parseTileId = (id: string): number | undefined => {
  const m = /^sv-(\d{1,9})$/.exec(id);
  return m ? Number(m[1]) : undefined;
};

// rent / buy stores, add-on channels and ad tiers are not services of their own
const NOT_A_SERVICE = /(channel|with ads|\bads\b|amazon video|store|google play|fandango|on demand)/i;
export const maybeService = (name: string): boolean => !NOT_A_SERVICE.test(name);

/** one key for a service's provider name and its network name ("Paramount Plus Premium" and "Paramount+", "Amazon Prime Video" and "Prime Video"); AMC+ and AMC stay two */
export const serviceKey = (name: string): string => normName(name).replace(/^amazon /, '').replace(/ (premium|essential|standard|basic)( plus)?$/, '');

/** "hbo max" is named after the channel "hbo" (keys from serviceKey) */
export const namedAfter = (service: string, channel: string): boolean => channel.length >= 2 && service.startsWith(`${channel} `);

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

/** an added service's page: everything TMDB lists on it, films and series */
export function addedCollection(t: Pick<AddedTile, 'id' | 'label' | 'tmdbId'>): CollectionDef {
  return { id: t.id, title: t.label, subtitle: t.label, group: 'studios', source: { movie: {}, tv: {}, providers: [t.tmdbId], votes: { movie: 25, tv: 10 } } };
}

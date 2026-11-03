// Live venue overlay (sports research 4/5): the court / rink / field with the last located events, and the accuracy gate that decides
// whether it may be shown at all. Honest by construction: only events the feed located are drawn, nobody's position is implied, and
// when ANY check fails the overlay shows nothing (never a best guess). Pure; unit tested in tests/unit/venue.test.ts.
import type { GameDetail, ShotMapData, ShotPoint } from './sports';
import { leagueById } from './sports';
import type { LiveOverlayMode, SportsViewPrefs } from './types';

/** a located feed this old (ms) is no longer "live" */
export const MAX_AGE_MS = 45_000;
/** at least this share of the score must be explained by located events (free throws / unlocated plays make up the rest) */
export const MIN_COVERAGE = 0.5;
/** at most this share of events may fall outside the surface before the whole feed is distrusted */
export const MAX_OUT_OF_BOUNDS = 0.15;
/** how long an event stays up in 'events' mode */
export const EVENT_MS = 6_000;

export type VenueReason =
  | 'off' | 'spoiler-free' | 'not-live' | 'wrong-game' | 'no-sport-surface' | 'no-data' | 'stale' | 'no-score'
  | 'out-of-bounds' | 'score-mismatch' | 'low-coverage' | 'no-sides';

export interface VenueOk { ok: true; kind: ShotMapData['kind']; points: ShotPoint[]; /** share of the score the located events explain, 0..1 (1 when there is no score to check) */ coverage: number }
export interface VenueNo { ok: false; reason: VenueReason }
export type VenueVerdict = VenueOk | VenueNo;

const n = (s?: string): number | undefined => {
  const v = parseInt(s ?? '', 10);
  return Number.isFinite(v) ? v : undefined;
};

/** is the point inside the surface of its sport (feet / feed units, with a little slack for the line itself) */
export function inBounds(kind: ShotMapData['kind'], p: Pick<ShotPoint, 'x' | 'y'>): boolean {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
  if (kind === 'hockey') return Math.abs(p.x) <= 100.5 && Math.abs(p.y) <= 43;
  if (kind === 'basketball') return p.x >= -0.5 && p.x <= 50.5 && p.y >= -5.5 && p.y <= 47.5;
  return p.x >= 0 && p.x <= 250 && p.y >= 0 && p.y <= 250;
}

/** the overlay mode for one league: a per-sport override wins over the profile default */
export function overlayMode(prefs: Pick<SportsViewPrefs, 'liveOverlay' | 'perSport'>, league: string): LiveOverlayMode {
  return prefs.perSport?.[league] ?? prefs.liveOverlay;
}

export interface GateInput {
  detail: GameDetail | undefined;
  /** the league / game the viewer is looking at; a detail for any other game is refused */
  league: string;
  gameId: string;
  mode: LiveOverlayMode;
  spoilerFree: boolean;
  now: number;
  /** when `detail` was fetched (ms epoch) */
  fetchedAt: number;
}

/**
 * May the venue overlay be drawn? Every check must pass:
 *  - the viewer wants it (mode not off) and scores are not hidden;
 *  - the detail is for THIS game, the game is in progress, and the feed was fetched within MAX_AGE_MS;
 *  - the sport has a surface (hockey, basketball, baseball) that matches the located shots;
 *  - events outside the surface are at most MAX_OUT_OF_BOUNDS of all (the rest are dropped from the drawing);
 *  - the located events never explain MORE than the scoreboard (hockey goals ≤ goals, basketball field-goal points ≤ points,
 *    baseball home runs ≤ runs) and at least MIN_COVERAGE of it for hockey / basketball.
 */
export function venueGate(i: GateInput): VenueVerdict {
  if (i.mode === 'off') return { ok: false, reason: 'off' };
  if (i.spoilerFree) return { ok: false, reason: 'spoiler-free' };
  const d = i.detail;
  if (!d) return { ok: false, reason: 'no-data' };
  if (d.league !== i.league || d.game.id !== i.gameId) return { ok: false, reason: 'wrong-game' };
  if (d.game.state !== 'in') return { ok: false, reason: 'not-live' };
  if (!(i.now - i.fetchedAt <= MAX_AGE_MS) || i.fetchedAt > i.now + 5_000) return { ok: false, reason: 'stale' };
  const lg = leagueById(i.league);
  const shots = d.shots;
  const want: ShotMapData['kind'] | undefined = lg?.sport === 'hockey' ? 'hockey' : lg?.sport === 'basketball' ? 'basketball' : lg?.sport === 'baseball' ? 'baseball' : undefined;
  if (!want) return { ok: false, reason: 'no-sport-surface' };
  if (!shots || shots.points.length === 0) return { ok: false, reason: 'no-data' };
  if (shots.kind !== want) return { ok: false, reason: 'no-sport-surface' };
  const sides = d.game.sides;
  if (!sides) return { ok: false, reason: 'no-sides' };
  const score = { away: n(sides[0].score), home: n(sides[1].score) };
  if (score.away === undefined || score.home === undefined) return { ok: false, reason: 'no-score' };

  const inside = shots.points.filter((p) => inBounds(want, p));
  if (shots.points.length - inside.length > shots.points.length * MAX_OUT_OF_BOUNDS) return { ok: false, reason: 'out-of-bounds' };

  const explained = { away: 0, home: 0 };
  for (const p of inside) {
    if (!p.made) continue;
    explained[p.side] += want === 'basketball' ? p.value ?? 2 : want === 'hockey' ? 1 : p.result === 'hr' ? 1 : 0;
  }
  if (explained.away > score.away || explained.home > score.home) return { ok: false, reason: 'score-mismatch' };
  const total = score.away + score.home;
  const coverage = want === 'baseball' || total === 0 ? 1 : (explained.away + explained.home) / total;
  // hockey goals and basketball field goals should account for most of a non-trivial score
  if (want !== 'baseball' && total >= 4 && coverage < MIN_COVERAGE) return { ok: false, reason: 'low-coverage' };
  return { ok: true, kind: want, points: inside, coverage };
}

/** ids of events in `points` that were not in `seen` (the first look sees none: nothing flashes on arrival) */
export function newEventIds(seen: Set<string> | undefined, points: { id: string }[]): string[] {
  if (!seen) return [];
  const out: string[] = [];
  for (const p of points) if (!seen.has(p.id)) out.push(p.id);
  return out;
}

/** how many of the latest events a pinned overlay keeps drawn (a small trail, so the surface stays readable on a TV corner) */
export const TRAIL = 12;
/** the events to draw: pinned → the last TRAIL; events → only those fresh within EVENT_MS (`at` = when each id first appeared) */
export function visibleEvents(mode: LiveOverlayMode, points: ShotPoint[], at: Map<string, number>, now: number): ShotPoint[] {
  if (mode === 'off') return [];
  if (mode === 'pinned') return points.slice(-TRAIL);
  return points.filter((p) => {
    const t = at.get(p.id);
    return t !== undefined && now - t < EVENT_MS;
  });
}

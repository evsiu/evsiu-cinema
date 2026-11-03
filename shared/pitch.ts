// MLB pitch overlay (pitch location / type / speed for the at-bat in progress) and its accuracy gate, in the pattern of shared/venue.ts:
// shown only for the requested live game, a fresh feed, an at-bat still in progress whose pitches number 1..n with no gap and whose
// balls/strikes, replayed pitch by pitch, equal the count the feed reports for the last pitch AND (when the feed gives one) its live
// situation count. Any failure draws nothing. Pure; unit tested in tests/unit/pitch.test.ts.
import type { GameDetail, PitchMapData, PitchPoint } from './sports';
import { leagueById } from './sports';
import type { LiveOverlayMode } from './types';
import { MAX_AGE_MS, EVENT_MS } from './venue';

export type PitchReason = 'off' | 'spoiler-free' | 'no-data' | 'wrong-game' | 'not-live' | 'stale' | 'no-sport-surface' | 'no-pitches' | 'ended' | 'out-of-bounds' | 'sequence' | 'count-mismatch';
export interface PitchOk { ok: true; atBatId: string; points: PitchPoint[]; bats?: PitchMapData['bats']; side?: PitchMapData['side'] }
export interface PitchNo { ok: false; reason: PitchReason }
export type PitchVerdict = PitchOk | PitchNo;

/** the pitch frame the feed uses (ESPN pitchCoordinate): generous, a coordinate outside it is a broken feed, not a wild pitch */
export const PITCH_X = { min: 0, max: 260 };
export const PITCH_Y = { min: 0, max: 300 };
/** a "typical" strike zone in that frame, measured from the feed's called strikes; drawn dashed and labelled approximate (batters differ) */
export const ZONE = { x1: 88, x2: 145, y1: 150, y2: 200 };
export const pitchInBounds = (p: Pick<PitchPoint, 'x' | 'y'>): boolean => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= PITCH_X.min && p.x <= PITCH_X.max && p.y >= PITCH_Y.min && p.y <= PITCH_Y.max;

/** replay balls / strikes from the pitch results (a foul is a strike only below two) and compare with what each pitch's own count says */
export function countConsistent(points: PitchPoint[]): boolean {
  let b = 0;
  let s = 0;
  for (const p of points) {
    if (p.result === 'ball') b++;
    else if (p.result === 'strike') s++;
    else if (p.result === 'foul') { if (s < 2) s++; }
    else if (p.result === 'inplay' || p.result === 'other') return false;   // the at-bat has its result: not a current at-bat
    if (p.balls !== b || p.strikes !== s) return false;
  }
  return true;
}

export interface PitchGateInput { detail: GameDetail | undefined; league: string; gameId: string; mode: LiveOverlayMode; spoilerFree: boolean; now: number; fetchedAt: number }

export function pitchGate(i: PitchGateInput): PitchVerdict {
  if (i.mode === 'off') return { ok: false, reason: 'off' };
  if (i.spoilerFree) return { ok: false, reason: 'spoiler-free' };
  const d = i.detail;
  if (!d) return { ok: false, reason: 'no-data' };
  if (d.league !== i.league || d.game.id !== i.gameId) return { ok: false, reason: 'wrong-game' };
  if (leagueById(i.league)?.sport !== 'baseball') return { ok: false, reason: 'no-sport-surface' };
  if (d.game.state !== 'in') return { ok: false, reason: 'not-live' };
  if (!(i.now - i.fetchedAt <= MAX_AGE_MS) || i.fetchedAt > i.now + 5_000) return { ok: false, reason: 'stale' };
  const pm = d.pitches;
  if (!pm || pm.points.length === 0) return { ok: false, reason: 'no-pitches' };
  if (pm.ended) return { ok: false, reason: 'ended' };
  if (pm.points.some((p) => !pitchInBounds(p))) return { ok: false, reason: 'out-of-bounds' };
  if (!pm.points.every((p, k) => p.n === k + 1)) return { ok: false, reason: 'sequence' };
  if (!countConsistent(pm.points)) return { ok: false, reason: 'count-mismatch' };
  const last = pm.points[pm.points.length - 1];
  // the feed's live count must equal the count after the last pitch; no live count to compare with = no overlay
  if (!pm.count || pm.count.balls !== last.balls || pm.count.strikes !== last.strikes) return { ok: false, reason: 'count-mismatch' };
  return { ok: true, atBatId: pm.atBatId, points: pm.points, bats: pm.bats, side: pm.side };
}

/** pinned → the whole at-bat; events → only the pitches first seen within EVENT_MS (`at` = when each id first appeared) */
export function visiblePitches(mode: LiveOverlayMode, points: PitchPoint[], at: Map<string, number>, now: number): PitchPoint[] {
  if (mode === 'off') return [];
  if (mode === 'pinned') return points;
  return now - (at.get(points[points.length - 1]?.id ?? '') ?? -Infinity) < EVENT_MS ? points : [];
}

/** "2-1 · 4 pitches" */
export function countLine(points: PitchPoint[]): string {
  const l = points[points.length - 1];
  return l ? `${l.balls}-${l.strikes} · ${points.length} pitch${points.length === 1 ? '' : 'es'}` : '';
}
/** "FF 97 mph" for the last pitch (type and speed as the feed gave them; either may be missing) */
export function pitchLine(p: PitchPoint | undefined): string {
  if (!p) return '';
  return [p.abbr ?? p.type, typeof p.mph === 'number' ? `${Math.round(p.mph)} mph` : ''].filter(Boolean).join(' ');
}

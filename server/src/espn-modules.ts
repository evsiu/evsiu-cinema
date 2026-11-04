// Normalisers for the per-sport centrepiece modules of the game page (bases, drives, ball spot, soccer shots). Pure functions over
// the ESPN summary payload the game page already fetches: nothing here calls a new source, and anything the feed does not give
// is left out (a module without data is not drawn).
import type { BallSpot, BaseSituation, Drive, SoccerShot } from '../../shared/sports';

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined);
type Side = 'away' | 'home';

/** MLB in progress: outs, balls, strikes, the three bases and the batter / pitcher (every field optional in the feed; outs/count are required for the module) */
export function baseSituation(sit: J | undefined, battingSide?: Side): BaseSituation | undefined {
  if (!sit || typeof sit !== 'object') return undefined;
  const { outs, balls, strikes } = sit;
  if (![outs, balls, strikes].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  if (outs < 0 || outs > 3 || balls < 0 || balls > 4 || strikes < 0 || strikes > 3) return undefined;
  const who = (x: J | undefined) => str(x?.athlete?.displayName) ?? str(x?.athlete?.shortName) ?? str(x?.displayName);
  return {
    outs, balls, strikes,
    bases: [!!sit.onFirst, !!sit.onSecond, !!sit.onThird],
    ...(who(sit.batter) ? { batter: who(sit.batter) } : {}),
    ...(who(sit.pitcher) ? { pitcher: who(sit.pitcher) } : {}),
    ...(battingSide ? { side: battingSide } : {}),
  };
}

const spotOf = (text: unknown, own: string, other: string): number | undefined => {
  const t = String(text ?? '').trim().toUpperCase();
  if (t === '50') return 50;
  const m = /^([A-Z]{2,4})\s+(\d{1,2})$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[2]);
  if (m[1] === own.toUpperCase()) return n;
  if (m[1] === other.toUpperCase()) return 100 - n;
  return undefined;
};

const driveKind = (r: string): Drive['kind'] => {
  const t = r.toUpperCase();
  if (/^(TD|TOUCHDOWN)/.test(t)) return 'td';
  if (/^(FG|FIELD GOAL)/.test(t)) return 'fg';
  if (/INT|FUMBLE|DOWNS|TURNOVER|SAFETY|MISSED FG|BLOCKED/.test(t)) return 'turnover';
  if (/PUNT/.test(t)) return 'punt';
  return 'other';
};

/** football drives, oldest first. Field positions come as "BUF 40": measured from the offence's own goal line they become 0..100, so a bar always points the way that team attacks. A drive whose positions cannot be read is skipped. */
export function footballDrives(drives: J | undefined, idToSide: Map<string, Side>, abbr: Record<Side, string>): Drive[] {
  const list = [...arr(drives?.previous), ...(drives?.current ? [drives.current] : [])];
  const out: Drive[] = [];
  for (const d of list) {
    const side = idToSide.get(String(d.team?.id));
    if (!side) continue;
    const other = abbr[side === 'away' ? 'home' : 'away'];
    const start = spotOf(d.start?.text, abbr[side], other);
    let end = spotOf(d.end?.text, abbr[side], other);
    if (start === undefined) continue;
    // a drive in progress has no end yet: stop at where its last play got to, else at the start
    if (end === undefined) end = typeof d.yards === 'number' ? Math.max(0, Math.min(100, start + d.yards)) : start;
    const result = str(d.shortDisplayResult) ?? str(d.result) ?? (d.isScore ? 'SCORE' : '');
    if (!result && d.end) continue;
    out.push({
      id: String(d.id ?? out.length), side, period: typeof d.start?.period?.number === 'number' ? d.start.period.number : undefined,
      start, end, plays: typeof d.offensivePlays === 'number' ? d.offensivePlays : undefined, yards: typeof d.yards === 'number' ? d.yards : undefined,
      time: str(d.timeElapsed?.displayValue), result: result || 'LIVE', kind: driveKind(result), scoring: d.isScore === true,
    });
  }
  return out;
}

/** where the ball is right now: the possessing team and its distance from its own goal line (ESPN gives yardsToEndzone) */
export function ballSpot(sit: J | undefined, idToSide: Map<string, Side>): BallSpot | undefined {
  if (!sit || typeof sit !== 'object') return undefined;
  const side = idToSide.get(String(sit.possession ?? sit.possessionTeam?.id ?? ''));
  const toGo = Number(sit.yardsToEndzone);
  if (!side || !Number.isFinite(toGo) || toGo < 0 || toGo > 100) return undefined;
  return {
    side, progress: 100 - toGo,
    ...(typeof sit.down === 'number' && sit.down > 0 ? { down: sit.down } : {}),
    ...(typeof sit.distance === 'number' && sit.distance > 0 ? { distance: sit.distance } : {}),
    ...(str(sit.downDistanceText) ? { text: str(sit.downDistanceText) } : {}),
  };
}

const SHOT_TYPES: Record<string, SoccerShot['result']> = { 'Goal': 'goal', 'Penalty - Scored': 'goal', 'Shot On Target': 'on', 'Shot Off Target': 'off', 'Shot Blocked': 'block' };

/** soccer shots with a measured pitch position (commentary plays carry fieldPositionX/Y on a 0..100 pitch, x towards the goal that team attacks). Fewer than five located shots → nothing. */
export function soccerShots(commentary: J[], nameToSide: Map<string, Side>): SoccerShot[] | undefined {
  const raw = soccerShotsWithText(commentary, nameToSide);
  return raw.length >= 5 ? raw.map(({ text: _t, ...s }) => s) : undefined;
}
/** the same shots with the commentary line (body part / situation are read from it for the xG estimate; never sent to the page) */
export function soccerShotsWithText(commentary: J[], nameToSide: Map<string, Side>): (SoccerShot & { text: string })[] {
  const out: (SoccerShot & { text: string })[] = [];
  for (const c of commentary) {
    const p = c?.play;
    const result = SHOT_TYPES[String(p?.type?.text ?? '')];
    if (!p || !result) continue;
    const side = nameToSide.get(String(p.team?.displayName ?? ''));
    const x = Number(p.fieldPositionX), y = Number(p.fieldPositionY);
    if (!side || p.fieldPositionX == null || p.fieldPositionY == null || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) continue;
    const secs = Number(p.clock?.value);
    if (!Number.isFinite(secs)) continue;
    out.push({
      id: String(p.id ?? c.sequence ?? out.length), x, y, side, result, minute: Math.floor(secs / 60), clock: str(p.clock?.displayValue) ?? `${Math.floor(secs / 60)}'`,
      ...(str(p.participants?.[0]?.athlete?.displayName) ? { player: str(p.participants[0].athlete.displayName) } : {}),
      text: String(c.text ?? p.text ?? ''),
    });
  }
  return out;
}

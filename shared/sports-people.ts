// Who is the face of a team in a game? Chosen only from data the game page already has (leaders, box score): never invented.
//   NFL / college football: the passing leader (the starting QB)      NBA / WNBA / college hoops: the leading scorer
//   MLB: the pitching leader (starter)                                NHL: top scorer, else the goalie (saves)
//   soccer: top scorer; cricket / rugby: the top performer
// After the final whistle `playerOfGame` picks the best stat line of the two featured performers. Pure functions, no I/O.
import type { BoxRow, GameDetail, LeaderPair, Performer, SportGame } from './sports';

export interface Featured {
  name: string;
  athleteId?: string;
  headshot?: string;
  pos?: string;
  /** "Starting QB", "Leading scorer" */
  role: string;
  /** the stat line behind the pick ("28 points") when there is one */
  line?: string;
  label?: string;
  side: 'away' | 'home';
}

interface Rule { match: RegExp[]; role: string }
const RULES: Record<string, Rule> = {
  football: { match: [/pass/i, /qb|quarter/i], role: 'Starting QB' },
  basketball: { match: [/^pts$|point|scor/i], role: 'Leading scorer' },
  baseball: { match: [/strikeout|pitch|\bera\b|\bwins?\b/i], role: 'Starting pitcher' },
  hockey: { match: [/goal|point|scor/i, /save/i], role: 'Top scorer' },
  soccer: { match: [/goal|scor/i], role: 'Top scorer' },
  cricket: { match: [/run|bat|wicket|bowl/i], role: 'Top performer' },
  rugby: { match: [/try|point|scor/i], role: 'Top performer' },
  'rugby-league': { match: [/try|point|scor/i], role: 'Top performer' },
};
const ruleFor = (sport: string): Rule => RULES[sport] ?? { match: [/./], role: 'Top performer' };

const pick = (p: LeaderPair, side: 'away' | 'home'): Performer | undefined => p[side];
const lead = (line: string): number => { const m = /-?\d+(?:\.\d+)?/.exec(line); return m ? Number(m[0]) : NaN; };
const toFeatured = (p: Performer, role: string, label: string, side: 'away' | 'home'): Featured => ({ name: p.name, athleteId: p.athleteId, headshot: p.headshot, pos: p.pos, role, line: p.line, label, side });

/** the featured performer of one side, from the game's leaders (rule order first, then any leader), else the box score's first player with a picture */
export function featuredFor(sport: string, d: Pick<GameDetail, 'leaders' | 'boxscore'>, side: 'away' | 'home'): Featured | undefined {
  const rule = ruleFor(sport);
  const leaders = d.leaders ?? [];
  for (const re of rule.match) {
    const hit = leaders.find((l) => re.test(l.label) && pick(l, side));
    if (hit) return toFeatured(pick(hit, side)!, rule.role, hit.label, side);
  }
  const any = leaders.find((l) => pick(l, side));
  if (any) return toFeatured(pick(any, side)!, rule.role, any.label, side);
  const team = d.boxscore?.[side === 'away' ? 0 : 1];
  const row: BoxRow | undefined = team?.groups.flatMap((g) => g.rows).find((r) => r.headshot);
  return row ? { name: row.name, athleteId: row.athleteId, headshot: row.headshot, pos: row.pos, role: rule.role, side } : undefined;
}

/** Player of the game: the better stat line of the two featured performers (higher leading number; level → the winning side). Only for a finished game. */
export function playerOfGame(sport: string, d: Pick<GameDetail, 'leaders' | 'boxscore'>, g: Pick<SportGame, 'state' | 'sides'>): Featured | undefined {
  if (g.state !== 'post') return undefined;
  const a = featuredFor(sport, d, 'away'), h = featuredFor(sport, d, 'home');
  const cand = [a, h].filter((x): x is Featured => !!x && !!x.line);
  if (!cand.length) return undefined;
  if (cand.length === 1) return { ...cand[0]!, role: 'Player of the game' };
  const [x, y] = cand as [Featured, Featured];
  const nx = lead(x.line!), ny = lead(y.line!);
  let best: Featured;
  if (Number.isFinite(nx) && Number.isFinite(ny) && nx !== ny) best = nx > ny ? x : y;
  else { const w = g.sides?.[0].winner ? 'away' : g.sides?.[1].winner ? 'home' : undefined; best = cand.find((c) => c.side === w) ?? x; }
  return { ...best, role: 'Player of the game' };
}

/** a roster entry good enough to stand for the team on its page: by sport (QB, starting pitcher, goalie / centre, forward), else the first player with a picture */
export function teamFace<T extends { pos?: string; headshot?: string; name: string }>(sport: string, roster: T[] | undefined): { player: T; role: string } | undefined {
  const withPic = (roster ?? []).filter((p) => p.headshot);
  if (!withPic.length) return undefined;
  const order: Record<string, [RegExp, string][]> = {
    football: [[/^QB$/i, 'Quarterback']],
    baseball: [[/^(SP|P)$/i, 'Pitcher']],
    hockey: [[/^C$/i, 'Centre'], [/^G$/i, 'Goalie']],
    basketball: [[/^G$|^PG$|^SG$|^F$|^C$/i, 'Starter']],
    soccer: [[/^(F|FW|ST|CF)$/i, 'Forward'], [/^(M|MF|AM|CM)$/i, 'Midfielder']],
  };
  for (const [re, role] of order[sport] ?? []) {
    const p = withPic.find((x) => re.test(x.pos ?? ''));
    if (p) return { player: p, role };
  }
  return { player: withPic[0]!, role: 'Featured player' };
}

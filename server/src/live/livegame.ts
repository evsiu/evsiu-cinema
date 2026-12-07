// Which live game is on the channel being played? Feeds the scoreboards of the sports that have a play-location surface
// (hockey, basketball, baseball) to shared/venue-link.ts and returns the single confident match, if any. Failure of any kind
// links nothing. Uses the ESPN scoreboards the hub already fetches (cached 20 s); no extra source.
import { LEAGUES, type Scoreboard } from '../../../shared/sports';
import { gameForChannel, type LinkChannel, type LinkGame, type LiveGameLink } from '../../../shared/venue-link';

export const SURFACE_SPORTS = new Set(['hockey', 'basketball', 'baseball']);
/** the leagues worth asking: those whose live data the overlay can draw */
export const SURFACE_LEAGUES = LEAGUES.filter((l) => l.kind === 'match' && SURFACE_SPORTS.has(l.sport)).map((l) => l.id);
/** a programme that could be a game: flagged sports, or "A vs B" / "A at B" / "A @ B" */
const MATCHUP = /\s(vs\.?|v\.?|at|@)\s/i;

export async function linkLiveGame(ch: LinkChannel & { now?: { title?: string; isSports?: boolean } }, scoreboard: (league: string) => Promise<Scoreboard>, now = Date.now()): Promise<LiveGameLink | undefined> {
  const title = ch.programs.find((x) => Date.parse(x.start) <= now && Date.parse(x.end) > now)?.title ?? '';
  if (!MATCHUP.test(title) && !MATCHUP.test(ch.now?.title ?? '')) return undefined;
  const boards = await Promise.all(SURFACE_LEAGUES.map((l) => scoreboard(l).catch(() => undefined)));
  const games: LinkGame[] = [];
  for (const b of boards) if (b) for (const game of b.games) games.push({ league: b.league, game });
  return gameForChannel(ch, games, now);
}

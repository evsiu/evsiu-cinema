// Sports shared helpers (the "around the leagues" fetch) and the skeletons that
// give every sports page a first paint with no layout shift. Data: the same scoreboards the league pages read
// (source.getScoreboard); nothing is stored. Kids profiles get no games from the source, so nothing shows for them.
import '../components/subtileSports';
import { useEffect, useRef } from 'react';
import { useApp, useData } from '../app/context';
import { loadPage, peekPage, registerPagePrep } from '../data/pages';
import type { CinemaSource } from '../../../shared/types';
import { safeNews } from '../../../shared/sports-spoilers';
import { leagueById, type League, type SportNewsItem } from '../../../shared/sports';
import type { AroundGame } from '../../../shared/sports-live';
import { ymd } from './sportsHub';
import { NewsBlock, useNearScreen } from './leagueParts';
import '../styles/sports3.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';

export { useNow } from './useNow';
import { useLiveRefresh } from './useLiveRefresh';

const DEFAULT_AROUND = ['nfl', 'nba', 'mlb', 'nhl', 'eng.1', 'usa.1'];

/** the leagues worth polling: the ones you follow first, then the big ones; head-to-head leagues only (they have scores) */
export function aroundLeagues(favTeams: string[] | undefined, max = 6): League[] {
  const ids = [...new Set([...(favTeams ?? []).map((k) => k.split(':')[0]!), ...DEFAULT_AROUND])];
  return ids.map((id) => leagueById(id)).filter((l): l is League => !!l && l.kind === 'match').slice(0, max);
}

/** today's games across a handful of leagues; refreshes every 30 s while something is live */
const aroundKey = (leagues: League[], day: string) => `around:${leagues.map((l) => l.id).join(',')}:${day}`;
async function fetchAround(source: CinemaSource, leagues: League[], day: string): Promise<AroundGame[]> {
  const boards = await Promise.all(leagues.map((l) => source.getScoreboard(l.id, day).then((b) => b.games.map((game) => ({ league: l.id, game }))).catch(() => [] as AroundGame[])));
  return boards.flat();
}

// a switch to Sports gets today's boards while the screen is still live (nav/pageFade.ts): the hub then draws its games at once instead of a
// skeleton that the fade had to wait for (the first Sports visit froze ~0.35 s, 12 Dec live check)
registerPagePrep('/sports', (source, ctx) => {
  const day = ymd(new Date());
  const leagues = aroundLeagues(ctx.favoriteTeams);
  const key = aroundKey(leagues, day);
  return peekPage(key) ? null : loadPage(key, () => fetchAround(source, leagues, day));
});

export function useAround(leagues: League[]) {
  const { source, profile } = useApp();
  const day = ymd(new Date());
  const key = leagues.map((l) => l.id).join(',');
  const d = useData<AroundGame[]>(() => fetchAround(source, leagues, day), [key, day, profile?.id], aroundKey(leagues, day));
  const live = (d.data ?? []).some((a) => a.game.state === 'in');
  useLiveRefresh(live, d.reload);
  return d;
}

export function SkeletonHero() {
  return (
    <div className="s4-hero sx-skel" aria-hidden="true">
      <span className="sk sk-line" style={{ width: '9rem' }} />
      <div className="sx-board">
        <span className="sk sk-circle" /><span className="sk sk-line" style={{ width: '4rem' }} /><span className="sk sk-circle" />
      </div>
      <span className="sk sk-line" style={{ width: '12rem' }} />
    </div>
  );
}

export function SkeletonRows({ n = 6, tall = false }: { n?: number; tall?: boolean }) {
  return (
    <div className="sx-skel-grid" aria-hidden="true" data-testid="sports-skeleton">
      {Array.from({ length: n }, (_, i) => <span key={i} className={`sk sk-card${tall ? ' tall' : ''}`} />)}
    </div>
  );
}

/** top stories from the two leagues you follow most; fetched only when the block scrolls near the screen (two requests, once) */
export function HubHeadlines({ leagues, onSettled }: { leagues: League[]; /** the headlines are in (or there are none): what sits below them can be placed */ onSettled?: () => void }) {
  const { source, profile, settings } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const near = useNearScreen(box);
  const ids = leagues.slice(0, 2).map((l) => l.id);
  const d = useData<SportNewsItem[]>(
    async () => {
      if (!near) return [];
      const lists = await Promise.all(ids.map((id) => source.getSportsNews(id).catch(() => [] as SportNewsItem[])));
      const out: SportNewsItem[] = [];
      for (let k = 0; k < 8; k++) for (const l of lists) if (l[k]) out.push(l[k]!);
      return out;
    },
    [near, ids.join(','), profile?.id],
    near ? `hubnews:${ids.join(',')}` : undefined,
  );
  const news = safeNews(d.data ?? [], settings.spoilerFree !== false);
  const settled = near && !d.loading && d.data !== undefined;
  useEffect(() => {
    if (settled) onSettled?.();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="s4-hubnews" ref={box}>
      {news.length > 0 && (
        <>
          <h2 className="sx-h">Headlines</h2>
          <NewsBlock items={news} prefix="HUBN" variant="brief" />
        </>
      )}
    </section>
  );
}

export function liveByLeague(items: AroundGame[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of items ?? []) if (a.game.state === 'in') out[a.league] = (out[a.league] ?? 0) + 1;
  return out;
}

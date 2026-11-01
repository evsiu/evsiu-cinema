// Sports pulse (design pass): the live hero + score ticker at the top of the Sports hub, shared helpers (a ticking clock,
// the "around the leagues" fetch) and the skeletons that give every sports page a first paint with no layout shift.
// Data: the same scoreboards the league pages read (source.getScoreboard); nothing is stored. Kids profiles get no games
// from the source, so nothing shows for them.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SlideRow } from '../components/SlideRow';
import { Focusable, FocusSection } from '../nav/spatial';
import { channelForBroadcast, leagueById, leagueTheme, teamKey, type League, type SportGame } from '../../../shared/sports';
import { accent, countdownLabel, leagueMark, pickFeatured, tickerOrder, type AroundGame } from '../../../shared/sports-live';
import type { LiveChannel } from '../../../shared/types';
import { Badge, ymd } from './sportsHub';
import '../styles/sports3.css';

/** re-renders every `ms` (default 30 s): countdowns and "live" ages stay true without a refetch */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const DEFAULT_AROUND = ['nfl', 'nba', 'mlb', 'nhl', 'eng.1', 'usa.1'];

/** the leagues worth polling: the ones you follow first, then the big ones; head-to-head leagues only (they have scores) */
export function aroundLeagues(favTeams: string[] | undefined, max = 6): League[] {
  const ids = [...new Set([...(favTeams ?? []).map((k) => k.split(':')[0]!), ...DEFAULT_AROUND])];
  return ids.map((id) => leagueById(id)).filter((l): l is League => !!l && l.kind === 'match').slice(0, max);
}

/** today's games across a handful of leagues; refreshes every 30 s while something is live */
export function useAround(leagues: League[]) {
  const { source, profile } = useApp();
  const day = ymd(new Date());
  const key = leagues.map((l) => l.id).join(',');
  const d = useData<AroundGame[]>(
    async () => {
      const boards = await Promise.all(leagues.map((l) => source.getScoreboard(l.id, day).then((b) => b.games.map((game) => ({ league: l.id, game }))).catch(() => [] as AroundGame[])));
      return boards.flat();
    },
    [key, day, profile?.id],
    `around:${key}:${day}`,
  );
  const live = (d.data ?? []).some((a) => a.game.state === 'in');
  useEffect(() => {
    if (!live) return;
    const t = setInterval(d.reload, 30_000);
    return () => clearInterval(t);
  }, [live, d.reload]);
  return d;
}

function StateChip({ g, hide, now }: { g: SportGame; hide: boolean; now: number }) {
  if (g.state === 'in') return <span className="sx-chip live"><i className="sg-dot" />{hide ? 'Live' : g.detail}</span>;
  if (g.state === 'post') return <span className="sx-chip">{hide ? 'Final' : g.detail}</span>;
  return <span className="sx-chip soon">{countdownLabel(Date.parse(g.start), now)}</span>;
}

function HeroSide({ s, g, hide }: { s: NonNullable<SportGame['sides']>[number]; g: SportGame; hide: boolean }) {
  return (
    <div className={`sx-hs${s.winner ? ' win' : ''}`}>
      <Badge s={s} size={84} />
      <b>{s.name}</b>
      {s.record && <small>{s.record}</small>}
      {g.state !== 'pre' && !hide && <strong className="sx-num">{s.score ?? ''}</strong>}
    </div>
  );
}

/** the feature card: a followed team's live game, else the closest live game, else the next to start */
function LiveHero({ item, channels, hide, now }: { item: AroundGame; channels: LiveChannel[]; hide: boolean; now: number }) {
  const nav = useNavigate();
  const { game: g, league: lid } = item;
  const lg = leagueById(lid);
  const th = leagueTheme(lid);
  if (!g.sides || !lg) return null;
  const a = accent(g.sides[0], th.a);
  const b = accent(g.sides[1], th.b);
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels);
  const open = () => nav(`/sports/game/${encodeURIComponent(lid)}/${encodeURIComponent(g.id)}`);
  return (
    <section className={`sx-hero k-${g.state}`} style={{ ['--ha' as string]: a, ['--hb' as string]: b }} data-testid="sports-hero">
      <span className="sx-mark" aria-hidden="true">{leagueMark(lg.short)}</span>
      <div className="sx-hero-top">
        <span className="sx-kicker">{g.state === 'in' ? 'Live now' : g.state === 'pre' ? 'Up next' : 'Final'} · {lg.short}</span>
        <StateChip g={g} hide={hide} now={now} />
      </div>
      <div className="sx-board">
        <HeroSide s={g.sides[0]} g={g} hide={hide} />
        <div className="sx-vs">
          <span>{g.state === 'pre' || hide ? 'VS' : '–'}</span>
          {hide && g.state !== 'pre' ? <small><Icon name="eye" size={13} /> Scores hidden</small> : g.note ? <small>{g.note}</small> : null}
        </div>
        <HeroSide s={g.sides[1]} g={g} hide={hide} />
      </div>
      <div className="sx-hero-foot">
        <span className="sx-meta">{[g.venue, g.broadcast].filter(Boolean).join(' · ')}</span>
        <FocusSection focusKey="SX-hero-actions" className="sx-actions" row>
          {carrier && (
            <Focusable className="btn btn-primary sx-watch" onEnter={() => nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`)} testId="hero-watch" label={`Watch on ${carrier.name}`}>
              <Icon name="play" size={16} /> {g.state === 'in' ? 'Watch live' : 'Watch'} · {carrier.name}
            </Focusable>
          )}
          <Focusable className="btn sx-open" onEnter={open} testId="hero-open" label="Game details">
            Game details
          </Focusable>
        </FocusSection>
      </div>
    </section>
  );
}

/** a compact score chip; opens the game */
function TickerChip({ a, i, hide, now, favs }: { a: AroundGame; i: number; hide: boolean; now: number; favs: Set<string> }) {
  const nav = useNavigate();
  const g = a.game;
  if (!g.sides) return null;
  const lg = leagueById(a.league);
  const th = leagueTheme(a.league);
  const mine = g.sides.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-'));
  return (
    <Focusable
      as="div"
      focusKey={`SX-T-${i}`}
      className={`sx-t k-${g.state}${mine ? ' mine' : ''}`}
      style={{ ['--ta' as string]: accent(g.sides[0], th.a), ['--tb' as string]: accent(g.sides[1], th.b) }}
      onEnter={() => nav(`/sports/game/${encodeURIComponent(a.league)}/${encodeURIComponent(g.id)}`)}
      testId={`ticker-${g.id}`}
      label={`${g.sides[0].name} versus ${g.sides[1].name}`}
    >
      <div className="sx-t-head"><b>{lg?.short ?? a.league}</b><StateChip g={g} hide={hide} now={now} /></div>
      {g.sides.map((s) => (
        <div key={s.name} className={`sx-t-row${s.winner ? ' win' : g.state === 'post' && s.winner === false ? ' lose' : ''}`}>
          <Badge s={s} size={24} />
          <span>{s.short || s.name}</span>
          {g.state !== 'pre' && !hide && <em>{s.score}</em>}
        </div>
      ))}
    </Focusable>
  );
}

export function SkeletonHero() {
  return (
    <div className="sx-hero sx-skel" aria-hidden="true">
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

/** hero + ticker; renders nothing when there are no games (kids profile, off-season) so the page just starts with Watch */
export function SportsPulse({ channels }: { channels: LiveChannel[] }) {
  const { settings } = useApp();
  const leagues = useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]);
  const around = useAround(leagues);
  const now = useNow();
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const items = around.data ?? [];
  const featured = useMemo(() => pickFeatured(items, favs, now), [items, favs, now]);
  const ticker = useMemo(() => tickerOrder(items, favs).filter((a) => a !== featured).slice(0, 18), [items, favs, featured]);
  if (!around.data) return <div className="sx-pulse"><SkeletonHero /></div>;
  if (!featured && !ticker.length) return null;
  const liveCount = items.filter((a) => a.game.state === 'in').length;
  return (
    <div className="sx-pulse" data-testid="sports-pulse">
      {featured && <LiveHero item={featured} channels={channels} hide={settings.spoilerFree} now={now} />}
      {ticker.length > 0 && (
        <div className="sx-ticker-wrap">
          <div className="sx-ticker-head">
            <h2 className="sx-h">Around the leagues</h2>
            {liveCount > 0 && <span className="sx-chip live"><i className="sg-dot" />{liveCount} live</span>}
          </div>
          <SlideRow><FocusSection focusKey="SX-ticker" className="sx-ticker" row testId="sports-ticker">
            {ticker.map((a, i) => <TickerChip key={`${a.league}:${a.game.id}`} a={a} i={i} hide={settings.spoilerFree} now={now} favs={favs} />)}
          </FocusSection></SlideRow>
        </div>
      )}
    </div>
  );
}

/** league id → how many of its games are live (the directory shows a pulse on those tiles) */
export function liveByLeague(items: AroundGame[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of items ?? []) if (a.game.state === 'in') out[a.league] = (out[a.league] ?? 0) + 1;
  return out;
}

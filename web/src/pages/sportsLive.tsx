// Sports pulse: the hub's hero carousel + score ticker, shared helpers (the "around the leagues" fetch) and the skeletons that
// give every sports page a first paint with no layout shift. Data: the same scoreboards the league pages read
// (source.getScoreboard); nothing is stored. Kids profiles get no games from the source, so nothing shows for them.
import '../components/subtileSports';
import { LeagueLogo } from '../components/sportsArt';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { LeadBar } from '../components/LeadBar';
import { SlideRow } from '../components/SlideRow';
import { useSubtiles } from '../components/useSubtiles';
import { Focusable, FocusSection } from '../nav/spatial';
import { channelForBroadcast, leagueById, leagueTheme, teamKey, type League, type SportGame, type SportNewsItem } from '../../../shared/sports';
import { accent, pickHeroes, tickerOrder, type AroundGame } from '../../../shared/sports-live';
import type { LiveChannel } from '../../../shared/types';
import { Badge, StateText, ymd } from './sportsHub';
import { NewsBlock, useNearScreen } from './leagueParts';
import '../styles/sports3.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';

export { useNow } from './useNow';
import { useNow } from './useNow';
import { useLiveRefresh } from './useLiveRefresh';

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
  useLiveRefresh(live, d.reload);
  return d;
}

function StateChip({ g, hide }: { g: SportGame; hide: boolean }) {
  return <span className={`sx-chip ${g.state === 'in' ? 'live' : g.state === 'pre' ? 'soon' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}<StateText g={g} hide={hide} /></span>;
}

function HeroSide({ s }: { s: NonNullable<SportGame['sides']>[number] }) {
  return (
    <div className={`s4-hs${s.winner ? ' win' : ''}`}>
      <Badge s={s} size={128} />
      <b>{s.name}</b>
      {s.record && <small>{s.record}</small>}
    </div>
  );
}

/** one slide: team logos either side, the score as the biggest thing on the page, a watch button when a channel carries it */
function HeroSlide({ item, hide }: { item: AroundGame; hide: boolean }) {
  const { game: g, league: lid } = item;
  const lg = leagueById(lid);
  const th = leagueTheme(lid);
  if (!g.sides || !lg) return null;
  const a = accent(g.sides[0], th.a);
  const b = accent(g.sides[1], th.b);
  const [x, y] = g.sides;
  const showScore = g.state !== 'pre' && !hide;
  return (
    <div className={`s4-slide k-${g.state}`} style={{ ['--ha' as string]: a, ['--hb' as string]: b }} data-league={lid}>
      <span className="s4-hero-mark pe-ghost" aria-hidden="true"><LeagueLogo league={lid} size={220} className="pe-ghost-logo" /></span>
      <div className="s4-hero-top">
        <span className="sx-kicker">{g.state === 'in' ? 'Live now' : g.state === 'pre' ? 'Up next' : 'Final'} · {lg.short}</span>
        <StateChip g={g} hide={hide} />
      </div>
      <div className="s4-board">
        <HeroSide s={x} />
        <div className="s4-mid">
          {showScore ? (
            <div className="s4-nums"><strong className={x.winner ? 'win' : ''}>{x.score ?? ''}</strong><span>–</span><strong className={y.winner ? 'win' : ''}>{y.score ?? ''}</strong></div>
          ) : (
            <div className="s4-nums vs"><span>{g.state === 'pre' ? new Date(g.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : 'VS'}</span></div>
          )}
          {hide && g.state !== 'pre' ? <small><Icon name="eyeOff" size={14} /> Scores hidden</small> : g.note ? <small>{g.note}</small> : null}
        </div>
        <HeroSide s={y} />
      </div>
      <LeadBar g={g} hide={hide} />
    </div>
  );
}

/** the live-now carousel: up to four games, live ones first. Left / right between slides; it only turns by itself on a pointer device */
function HeroCarousel({ items, channels, hide }: { items: AroundGame[]; channels: LiveChannel[]; hide: boolean }) {
  const nav = useNavigate();
  const [ix, setIx] = useState(0);
  const paused = useRef(false);
  const count = items.length;
  const cur = items[Math.min(ix, count - 1)];
  const step = useCallback((d: number) => setIx((i) => (i + d + count) % count), [count]);
  useEffect(() => {
    const tv = document.documentElement.classList.contains('layout-tv') || document.documentElement.classList.contains('tv');
    const calm = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (count < 2 || tv || calm) return;
    const t = setInterval(() => !paused.current && !document.hidden && setIx((i) => (i + 1) % count), 9000);
    return () => clearInterval(t);
  }, [count]);
  useEffect(() => { if (ix >= count) setIx(0); }, [ix, count]);
  if (!cur?.game.sides) return null;
  const g = cur.game;
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels);
  const open = () => nav(`/sports/game/${encodeURIComponent(cur.league)}/${encodeURIComponent(g.id)}`);
  return (
    <section className={`s4-hero k-${g.state}`} data-testid="sports-hero" onPointerEnter={() => (paused.current = true)} onPointerLeave={() => (paused.current = false)}>
      <HeroSlide key={`${cur.league}:${g.id}`} item={cur} hide={hide} />
      <div className="s4-hero-foot">
        <span className="sx-meta">{[g.venue, g.broadcast].filter(Boolean).join(' · ')}</span>
        <FocusSection focusKey="SX-hero-actions" className="sx-actions" row>
          {carrier && (
            <Focusable className="btn btn-primary sx-watch" onEnter={() => nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`)} onFocused={() => (paused.current = true)} testId="hero-watch" label={`Watch on ${carrier.name}`}>
              <Icon name="play" size={18} /> {g.state === 'in' ? 'Watch live' : 'Watch'} · {carrier.name}
            </Focusable>
          )}
          <Focusable className="btn sx-open" onEnter={open} onFocused={() => (paused.current = true)} testId="hero-open" label="Game details">
            Game details
          </Focusable>
          {count > 1 && (
            <>
              <Focusable className="chip icon s4-step" onEnter={() => step(-1)} testId="hero-prev" label="Previous game"><Icon name="back" size={18} /></Focusable>
              <span className="s4-dots" aria-label={`Game ${ix + 1} of ${count}`}>{items.map((a, k) => <i key={a.game.id} className={k === ix ? 'on' : ''} />)}</span>
              <Focusable className="chip icon s4-step next" onEnter={() => step(1)} testId="hero-next" label="Next game"><Icon name="back" size={18} /></Focusable>
            </>
          )}
        </FocusSection>
      </div>
    </section>
  );
}

/** a compact score chip; opens the game */
function TickerChip({ a, i, hide, favs, pre = 'SX-T' }: { a: AroundGame; i: number; hide: boolean; favs: Set<string>; pre?: string }) {
  const nav = useNavigate();
  const g = a.game;
  const hold = useSubtiles('sportGame', { league: a.league, g }, g.sides ? `${g.sides[0].name} versus ${g.sides[1].name}` : g.name);
  if (!g.sides) return null;
  const lg = leagueById(a.league);
  const th = leagueTheme(a.league);
  const mine = g.sides.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-'));
  return (
    <Focusable
      as="div"
      focusKey={`${pre}-${i}`}
      extraProps={hold}
      className={`sx-t k-${g.state}${mine ? ' mine' : ''}`}
      style={{ ['--ta' as string]: accent(g.sides[0], th.a), ['--tb' as string]: accent(g.sides[1], th.b) }}
      onEnter={() => nav(`/sports/game/${encodeURIComponent(a.league)}/${encodeURIComponent(g.id)}`)}
      testId={`ticker-${g.id}`}
      label={`${g.sides[0].name} versus ${g.sides[1].name}`}
    >
      <div className="sx-t-head"><b className="pe-head">{lg ? <LeagueLogo league={a.league} size={34} /> : a.league}{mine ? ' · yours' : ''}</b><StateChip g={g} hide={hide} /></div>
      {g.sides.map((s) => (
        <div key={s.name} className={`sx-t-row${s.winner ? ' win' : g.state === 'post' && s.winner === false ? ' lose' : ''}`}>
          <Badge s={s} size={32} />
          <span>{s.short || s.name}</span>
          {g.state !== 'pre' && !hide && <em>{s.score}</em>}
        </div>
      ))}
    </Focusable>
  );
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
  const { source, profile } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const near = useNearScreen(box);
  const ids = leagues.slice(0, 2).map((l) => l.id);
  const d = useData<SportNewsItem[]>(
    async () => {
      if (!near) return [];
      const lists = await Promise.all(ids.map((id) => source.getSportsNews(id).catch(() => [] as SportNewsItem[])));
      const out: SportNewsItem[] = [];
      for (let k = 0; k < 3; k++) for (const l of lists) if (l[k]) out.push(l[k]!);
      return out;
    },
    [near, ids.join(','), profile?.id],
    near ? `hubnews:${ids.join(',')}` : undefined,
  );
  const settled = near && !d.loading && d.data !== undefined;
  useEffect(() => {
    if (settled) onSettled?.();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="s4-hubnews" ref={box}>
      {d.data && d.data.length > 0 && (
        <>
          <h2 className="sx-h">Headlines</h2>
          <NewsBlock items={d.data} prefix="HUBN" variant="brief" />
        </>
      )}
    </section>
  );
}

/** the Leagues view's top: hero carousel, score ticker and headlines; renders nothing when there are no games (kids profile, off-season) */
export function SportsPulse({ channels, around }: { channels: LiveChannel[]; around?: AroundGame[] }) {
  const { settings } = useApp();
  const leagues = useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]);
  const own = useAround(around ? [] : leagues);
  const now = useNow();
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const data = around ?? own.data;
  const items = useMemo(() => data ?? [], [data]);
  const heroes = useMemo(() => pickHeroes(items, favs, now), [items, favs, now]);
  const isMine = useCallback((a: AroundGame) => !!a.game.sides?.some((x) => favs.has(teamKey(a.league, x.teamId) ?? '-')), [favs]);
  // "My teams today": followed teams' games (not already the hero) get their own rail above the rest
  const mine = useMemo(() => items.filter((a) => a.game.sides && isMine(a) && !heroes.includes(a)).slice(0, 8), [items, isMine, heroes]);
  const ticker = useMemo(() => tickerOrder(items, favs).filter((a) => !heroes.includes(a) && !mine.includes(a)).slice(0, 18), [items, favs, heroes, mine]);
  if (!data) return <div className="sx-pulse"><SkeletonHero /></div>;
  if (!heroes.length && !ticker.length && !mine.length) return null;
  const liveCount = items.filter((a) => a.game.state === 'in').length;
  return (
    <div className="sx-pulse" data-testid="sports-pulse">
      {heroes.length > 0 && <HeroCarousel items={heroes} channels={channels} hide={settings.spoilerFree} />}
      {mine.length > 0 && (
        <div className="sx-ticker-wrap sx-mine" data-testid="sports-mine">
          <div className="sx-ticker-head"><h2 className="sx-h">My teams today</h2></div>
          <SlideRow><FocusSection focusKey="SX-mine" className="sx-ticker" row>
            {mine.map((a, i) => <TickerChip key={`${a.league}:${a.game.id}`} a={a} i={i} hide={settings.spoilerFree} favs={favs} pre="SX-M" />)}
          </FocusSection></SlideRow>
        </div>
      )}
      {ticker.length > 0 && (
        <div className="sx-ticker-wrap">
          <div className="sx-ticker-head">
            <h2 className="sx-h">Around the leagues</h2>
            {liveCount > 0 && <span className="sx-chip live"><i className="sg-dot" />{liveCount} live</span>}
          </div>
          <SlideRow><FocusSection focusKey="SX-ticker" className="sx-ticker" row testId="sports-ticker">
            {ticker.map((a, i) => <TickerChip key={`${a.league}:${a.game.id}`} a={a} i={i} hide={settings.spoilerFree} favs={favs} />)}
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

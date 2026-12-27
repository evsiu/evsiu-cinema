// One full page per league. Masthead (name, live pills, tools) -> sticky tabs (+ the day strip on Scores) -> the tab body.
// Overview leads with the featured game and today's games beside a standings panel, then Watch, Leaders and Headlines;
// Scores, Standings, Leaders and News give each its own room. Data: ESPN through the BFF (getScoreboard / getStandings /
// getSportsLeaders / getSportsNews); nothing is stored. Design notes: docs/sports-hub-league-design.md.
import { registerAhead } from '../data/pages';
import { usePageTitle } from '../app/pageTitle';
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { EmptyState, ErrorNote } from '../components/ui';
import { Focusable, FocusSection, setFocus, useInitialFocus } from '../nav/spatial';
import { LeagueGames } from './leagueGames';
import { LeagueStats, type StatsRep } from './leagueStats';
import { channelsForLeague, hasTable, leagueById, rankingKind, leagueTheme, teamKey, type League, type LeagueLeaders, type SportGame, type SportSide } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import { DEFAULT_SPORTS_VIEW } from '../../../shared/types';
import { leagueMark, margin } from '../../../shared/sports-live';
import { LeagueLogo } from '../components/sportsArt';
import { buildBracket, capSections, sectionGames } from '../../../shared/sports-game-ui';
import { addDays, Detail, GameCard, hasPlayoffPicture, StandingsView, ymd } from './sportsHub';
import { ChannelChips, DayStrip, FeaturedGame, LeaderBoardPanel, MiniTable, NewsBlock } from './leagueParts';
import { BracketView } from './sportsBracket';
import { SkeletonRows } from './sportsLive';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports3.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import { usePageState, usePageStateOf } from '../nav/restore';
import { fadeSwap } from '../nav/pageFade';
import LiveDock from '../components/LiveDock';
import { useLiveRefresh } from './useLiveRefresh';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';
import { NO_CHANNELS, NO_RECORDINGS } from '../data/none';

// four tabs at most (the TV rule): Scores carries what used to be the Overview (featured game, today, standings, Watch)
type Tab = 'scores' | 'standings' | 'leaders' | 'news';
const BRACKET_DAYS = 6; // a tournament view reads this many days either side of today
const CARD_CAP = 24; // game cards mounted at once on Scores (a college Saturday has 60+)

/** the masthead's kicker is ONE line: "Group · tagline" when that fits the column (measured with the real font), else the group alone */
function LeagueKicker({ group, tagline }: { group: string; tagline?: string }) {
  const ref = useRef<HTMLElement>(null);
  const full = tagline ? `${group} \u00b7 ${tagline}` : group;
  const [text, setText] = useState(group);
  const blockedAt = useRef(0); // a width at which the full line was seen to overflow (the canvas measure can be a little off before a font arrives)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      if (!tagline || el.clientWidth <= blockedAt.current) return setText(group);
      const cs = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx || !el.clientWidth) return setText(group);
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const t = cs.textTransform === 'uppercase' ? full.toUpperCase() : full;
      const w = ctx.measureText(t).width + (parseFloat(cs.letterSpacing) || 0) * t.length;
      setText(w <= el.clientWidth - 2 ? full : group);
    };
    fit();
    // the column's width settles after the pills beside it render, and again when the viewport changes: measure on every change of it
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    ro?.observe(el);
    window.addEventListener('resize', fit);
    const fonts = (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts;
    void fonts?.ready?.then(fit);
    return () => { ro?.disconnect(); window.removeEventListener('resize', fit); };
  }, [group, tagline, full]);
  // verify what was painted: if the full line does not fit after all, fall back to the group and remember the width
  useEffect(() => {
    const el = ref.current;
    if (el && text !== group && el.scrollWidth > el.clientWidth + 1) { blockedAt.current = Math.max(blockedAt.current, el.clientWidth); setText(group); }
  }, [text, group]);
  return <small className="lg-kicker" ref={ref} title={full}>{text}</small>;
}

function UnknownLeague() {
  const nav = useNavigate();
  return (
    <div className="page">
      <EmptyState title="That league isn’t covered here" primary={{ label: 'All sports', onEnter: () => nav('/sports'), testId: 'league-back' }} />
    </div>
  );
}

registerAhead('/sports/league/', (source, id) => {
  const league = leagueById(decodeURIComponent(id));
  if (!league) return;
  void source.getScoreboard(league.id, ymd(addDays(0)));
  if (hasTable(league)) void source.getStandings(league.id);
  void source.getSportsLeaders(league.id);
  void source.getSportsNews(league.id);
});

export function LeaguePage() {
  const { id = '' } = useParams();
  const league = leagueById(id);
  if (!league) return <UnknownLeague />;
  return <LeagueBody key={league.id} league={league} />;
}

function LeagueBody({ league }: { league: League }) {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const theme = leagueTheme(league.id);
  const hide = settings.spoilerFree;
  // hide-by-exclusion, per profile (saved with the settings): a group added later shows by default
  const sv = settings.sportsView ?? DEFAULT_SPORTS_VIEW;
  const gkey = (g: string) => `${league.id}.overview.${g}`; // kept: saved choices from before the Overview tab was folded into Scores
  const shown = (g: string) => !sv.hidden.includes(gkey(g));
  const flip = (g: string) => setSettings({ ...settings, sportsView: { ...sv, hidden: shown(g) ? [...sv.hidden, gkey(g)] : sv.hidden.filter((k) => k !== gkey(g)) } });
  const [custom, setCustom] = useState(false);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const [tabRaw, setTab] = usePageStateOf<Tab | 'overview'>('tab', 'scores');
  /** the tabs strip has no plate of its own; once it holds at the top and the page runs under it, it gets one (.s4-nav.stuck) */
  const navIo = useRef<IntersectionObserver | null>(null);
  const navTop = useCallback((mark: HTMLDivElement | null) => {
    navIo.current?.disconnect();
    const strip = mark?.nextElementSibling;
    if (!strip || typeof IntersectionObserver === 'undefined') return;
    const top = parseFloat(getComputedStyle(strip).top) || 0;
    navIo.current = new IntersectionObserver(([e]) => strip.classList.toggle('stuck', !e!.isIntersecting && e!.boundingClientRect.top <= top + 1), { rootMargin: `-${Math.ceil(top) + 1}px 0px 0px 0px` });
    navIo.current.observe(mark);
  }, []);
  const v2On = !!settings.sportsV2;
  // (Sports v2: one Stats tab has the standings and the stat leaders; a Leaders tab remembered from before opens there)
  const tab: Tab = tabRaw === 'overview' ? 'scores' : v2On && tabRaw === 'leaders' ? 'standings' : tabRaw;
  // how the standings are drawn (v1: table or bracket; v2 also the playoff picture). ("leaders", a v2 view for a day, reads as the table)
  const [stView, setStView] = usePageStateOf<StatsRep | 'leaders'>('stview', 'table', true);
  useEffect(() => {
    if (v2On && tabRaw === 'leaders') setTab('standings');
  }, [v2On, tabRaw]); // eslint-disable-line react-hooks/exhaustive-deps
  const [offset, setOffset] = usePageState('offset', 0, true);
  const [cap, setCap] = useState(CARD_CAP);
  const [leaderIx, setLeaderIx] = usePageState('leaderIx', 0, true);
  const [game, setGame] = useState<SportGame | null>(null);
  // Sports v2: the first tab is Games (pages/leagueGames.tsx), one list over a window of days; the day strip, the Watch rail, the featured
  // game, the cards, the standings beside them and the channel chips are hidden for now, and so is Customize (it only chose among those)
  const v2 = !!settings.sportsV2;
  const [gamesNow, setGamesNow] = useState<string | undefined>(undefined);
  const date = ymd(addDays(v2 ? 0 : offset));
  const today = ymd(addDays(0));
  const sb = useData(() => source.getScoreboard(league.id, date), [league.id, date, profile?.id], `sb:${league.id}:${date}`);
  usePageTitle(league.name);
  const todayBoard = useData(() => (date === today ? Promise.resolve(undefined) : source.getScoreboard(league.id, today)), [league.id, date, today, profile?.id], date === today ? undefined : `sb:${league.id}:${today}`);
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }), [], 'live:guide:sports', NO_CHANNELS);
  // the DVR list is only for the Watch rail, which only the overview shows
  const wantRec = !v2 && tab === 'scores' && offset === 0 && shown('timeline');
  const rec = useData(() => (wantRec ? source.getRecordings() : Promise.resolve(undefined)), [wantRec], wantRec ? 'live:recordings' : undefined, NO_RECORDINGS);
  const st = useData(() => (hasTable(league) ? source.getStandings(league.id) : Promise.resolve(undefined)), [league.id, profile?.id], hasTable(league) ? `st:${league.id}` : undefined);
  const leaders = useData<LeagueLeaders | undefined>(() => source.getSportsLeaders(league.id), [league.id, profile?.id], `ld:${league.id}`);
  const news = useData(() => source.getSportsNews(league.id), [league.id, profile?.id], `news:${league.id}`);
  const games = useMemo(() => sb.data?.games ?? [], [sb.data]);
  // a tournament league (a game carries a round note) gets a Bracket view; its rounds are read from the days around today, only when it is opened
  const dayBracket = useMemo(() => buildBracket([...games, ...(todayBoard.data?.games ?? [])]), [games, todayBoard.data]);
  const bracketOn = league.kind === 'match' && dayBracket.length > 0;
  // the standings are there when the league has a table with rows, or a bracket
  const hasStandings = (hasTable(league) && !(st.data && !st.data.groups.length) && !(st.error && !st.data && !league.standings)) || bracketOn;
  // how they are drawn: the ways this league has (v2's Stats tab offers them as one switch), the remembered one if it is among them
  const reps: StatsRep[] = [...(hasTable(league) && hasStandings ? (['table'] as const) : []), ...(v2On && hasPlayoffPicture(st.data, league) ? (['picture'] as const) : []), ...(bracketOn ? (['bracket'] as const) : [])];
  const view: StatsRep = reps.includes(stView as StatsRep) ? (stView as StatsRep) : reps[0] ?? 'table';
  const wantBracket = bracketOn && tab === 'standings' && (view === 'bracket' || !hasTable(league));
  const wide = useData(() => (wantBracket ? Promise.all(Array.from({ length: BRACKET_DAYS * 2 + 1 }, (_, k) => source.getScoreboard(league.id, ymd(addDays(k - BRACKET_DAYS))).catch(() => undefined))) : Promise.resolve(undefined)), [wantBracket, league.id, profile?.id], wantBracket ? `bk:${league.id}:${today}` : undefined);
  const rounds = useMemo(() => wide.data ? buildBracket(wide.data.flatMap((b) => b?.games ?? [])) : dayBracket, [wide.data, dayBracket]);
  const todays = useMemo(() => (date === today ? sb.data : todayBoard.data)?.games ?? [], [date, today, sb.data, todayBoard.data]);
  const live = useMemo(() => todays.filter((g) => g.state === 'in'), [todays]);
  const [pill, setPill] = usePageStateOf<null | 'live' | 'today'>('pill', null, true);
  // the featured game: a followed team's live game, else the closest live game, else the next to start
  const feature = useMemo(() => {
    const m = todays.filter((g) => g.sides);
    const mine = (g: SportGame) => (g.sides?.some((s) => favs.has(teamKey(league.id, s.teamId) ?? '-')) ? 1 : 0);
    const l = m.filter((g) => g.state === 'in').sort((a, b) => mine(b) - mine(a) || margin(a) - margin(b));
    return l[0] ?? m.filter((g) => g.state === 'pre').sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  }, [todays, favs, league.id]);
  const channels = useMemo(() => guide.data ?? [], [guide.data]);
  // every channel that carries this league: its own channels, the networks of today's games, anything airing it now
  const carriers = useMemo(() => channelsForLeague(league, channels, todays.map((g) => g.broadcast)), [league, channels, todays]);
  const onAir = useCallback((c: LiveChannel) => c.programs.find((p) => Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now()), []);
  // keep the scoreboard current while anything is live today (the board being looked at, or today's behind another day)
  const liveNow = live.length > 0;
  const refresh = date === today ? sb.reload : todayBoard.reload;
  useLiveRefresh(liveNow, refresh);
  useInitialFocus('LG-tab-scores', [league.id]);
  const toggle = useCallback((s: SportSide) => {
    const k = teamKey(league.id, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  }, [league.id, favs, settings, setSettings]);
  // (`d`: the day of the board the game came from; the Games list passes each game's own)
  const open = useCallback((g: SportGame, d: string = date) => (g.sides && league.kind === 'match' ? nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`) : g.field || g.bouts ? nav(`/sports/event/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}?d=${d}`) : setGame(g)), [league, nav, date]);
  const boards = leaders.data?.boards ?? [];
  const tabs: Tab[] = v2
    ? ['scores', ...(hasStandings || boards.length ? (['standings'] as Tab[]) : []), 'news']
    : ['scores', ...(hasStandings ? (['standings'] as Tab[]) : []), ...(boards.length ? (['leaders'] as Tab[]) : []), 'news'];
  const label: Record<Tab, string> = { scores: v2 ? 'Games' : league.kind === 'field' ? 'Results' : 'Scores', standings: v2 ? 'Stats' : rankingKind(league) ? 'Rankings' : 'Standings', leaders: 'Leaders', news: 'News' };
  const noun = league.kind === 'field' ? 'events' : 'games';
  const pick = (t: Tab) => fadeSwap(() => { setTab(t); setCap(CARD_CAP); });

  let n = 0;
  const grid = (list: SportGame[]) => (
    <div className="sg-grid lg-games">
      {list.map((g) => (
        <GameCard key={g.id} g={g} i={n++} league={league} hide={hide} favs={favs} channels={channels} open={open} />
      ))}
    </div>
  );
  const sections = (list: SportGame[]) => {
    const s = sectionGames(list, (g) => !!g.sides?.some((x) => favs.has(teamKey(league.id, x.teamId) ?? '-')));
    // live and upcoming share one grid (a lone live card would otherwise leave a row mostly empty)
    const now = [...s.live, ...s.pre];
    const lists = [s.mine, now, s.post];
    const { kept, hidden } = capSections(lists, cap);
    const titles = ['Your teams', s.live.length && s.pre.length ? 'Live & upcoming' : s.live.length ? 'Live now' : league.kind === 'match' ? 'Upcoming' : 'Coming up', league.kind === 'match' ? 'Final' : 'Results'];
    const keys = ['mine', 'live', 'post'];
    return (
      <>
        {kept.map((l, k) => l.length ? (
          <FocusSection key={keys[k]} focusKey={`SB-${keys[k]}`} className="lg-block" row>
            <h2 className="lg-h">{titles[k]} <small>{lists[k]!.length}</small></h2>
            {grid(l)}
          </FocusSection>
        ) : null)}
        {hidden > 0 && <Focusable className="chip lg-more" onEnter={() => setCap(cap + CARD_CAP)} testId="scores-more">Show {Math.min(hidden, CARD_CAP)} more · {hidden} left</Focusable>}
      </>
    );
  };
  const leadStat = (g: SportGame) => (g.sides ? `${g.sides[0].short} · ${g.sides[1].short}` : g.name);

  const tabsEl = (
    <FocusSection focusKey="LG-tabs" className="sg-seg glass-seg s4-tabs" row>
      {tabs.map((t) => (
        <Focusable key={t} focusKey={`LG-tab-${t}`} className={`seg${t === tab ? ' on' : ''}`} onEnter={() => pick(t)} testId={`league-tab-${t}`} selected={t === tab}
          onArrow={(dir) => {
            if (!v2 || dir !== 'down') return true;
            if (tab === 'scores' && gamesNow) return (setFocus(gamesNow), false);
            // Stats: Down from the tabs starts at the head of the standings (the tabs sit over the leaders column, where Down would land)
            const first = tab === 'standings' ? document.querySelector('[data-testid="league-stats"] [data-fk]')?.getAttribute('data-fk') : null;
            return first ? (setFocus(first), false) : true;
          }}>
          {label[t]}
        </Focusable>
      ))}
    </FocusSection>
  );

  const leadersEl = boards.length > 0 ? (
    <div className="s4-lead" data-testid="leaders">
      <FocusSection focusKey="LG-leaders-cats" className="s4-cats" row>
        {boards.map((b, i) => (
          <Focusable key={b.key} focusKey={`LG-cat-${i}`} className={`chip${i === Math.min(leaderIx, boards.length - 1) ? ' on' : ''}`} selected={i === Math.min(leaderIx, boards.length - 1)} onEnter={() => setLeaderIx(i)} testId={`leader-cat-${b.key}`}>
            {b.label}
          </Focusable>
        ))}
      </FocusSection>
      <LeaderBoardPanel key={boards[Math.min(leaderIx, boards.length - 1)]!.key} b={boards[Math.min(leaderIx, boards.length - 1)]!} lid={league.id} prefix="LG-LB" />
    </div>
  ) : null;

  return (
    // Sports v2 (14 Dec 2026): no tagline under the name, and a smaller name (sports-studio-league.css .lm-v2); the header is one line with the
    // tabs in it (.lm-compact), so the Games list below gets the height
    <div className={`page league-page lm sx2${settings.sportsV2 ? ' lm-v2 lm-compact' : ''}`} data-testid="league-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <LiveDock shortcut={false} />
      <header className="lm-head">
        <span className="lm-mark" aria-hidden="true">{leagueMark(league.short)}</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
            <Icon name="back" size={v2 ? 20 : 16} />{!v2 && ' All sports'}
          </Focusable>
          <div className="lm-id">
            <LeagueLogo league={league.id} size={v2 ? 56 : 96} className="lm-tile" />
            <div className="lm-title">
              <LeagueKicker group={league.group} tagline={settings.sportsV2 ? undefined : theme.tagline} />
              <h1>{league.name}</h1>
            </div>
          </div>
          {v2 && <div className="lm-tabs">{tabsEl}</div>}
          <FocusSection focusKey="LG-tools" className="lm-tools" row>
            {/* (v2: the Games list itself shows what is live and today) */}
            {!v2 && live.length > 0 && <Focusable className="lg-pill live" onEnter={() => setPill(pill === 'live' ? null : 'live')} testId="pill-live" selected={pill === 'live'} label={`${live.length} live now. Show which`}><i className="sg-dot" /> {live.length} live now</Focusable>}
            {!v2 && todays.length > 0 && <Focusable className="lg-pill" onEnter={() => setPill(pill === 'today' ? null : 'today')} testId="pill-today" selected={pill === 'today'} label={`${todays.length} ${noun} today. Show which`}>{todays.length} {todays.length === 1 ? noun.replace(/s$/, '') : noun} today</Focusable>}
            {league.id === 'f1' && (
              <Focusable className="chip lg-f1" onEnter={() => nav('/sports/f1')} testId="league-f1" label="Season analytics">
                <Icon name="sports" size={16} /> Season analytics
              </Focusable>
            )}
            {!v2 && <Focusable className="chip icon lg-custom" onEnter={() => setCustom((v) => !v)} testId="customize-toggle" selected={custom} label="Customize which sections show on this page">
              <Icon name="settings" size={18} />
              <span className="sp-tool-label">Customize</span>
            </Focusable>}
            <Focusable className="chip icon lg-spoil" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree} label={settings.spoilerFree ? 'Scores hidden. Show scores' : 'Scores shown. Hide scores'}>
              <Icon name={settings.spoilerFree ? 'eyeOff' : 'eye'} size={18} />
              <span className="sp-tool-label">{settings.spoilerFree ? 'Scores hidden' : 'Scores shown'}</span>
            </Focusable>
          </FocusSection>
        </div>
        {pill && (
          <ul className="lg-pill-list lm-pills" data-testid="pill-list" aria-label={pill === 'live' ? 'Live now' : 'Today'}>
            {(pill === 'live' ? live : todays).map((g) => (
              <li key={g.id}>
                <Focusable as="div" className="lg-pl-row" onEnter={() => nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`)} testId={`pill-game-${g.id}`} label={g.sides ? `${g.sides[0].name} versus ${g.sides[1].name}` : g.name}>
                  <span className="lg-pl-t">{leadStat(g)}</span>
                  <span className={`lg-pl-s${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'pre' ? new Date(g.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Final'}{airsOn(g) ? ` · ${airsOn(g)}` : ''}</span>
                </Focusable>
              </li>
            ))}
          </ul>
        )}
      </header>
      {custom && !v2 && tab === 'scores' && (
        <FocusSection focusKey="LG-custom" className="lg-custom-panel" row testId="customize-panel">
          <small>Show on {league.short} Scores (saved to your profile)</small>
          {([['timeline', 'Watch'], ['channels', 'Channels'], ['standings', 'Standings']] as const).map(([g, t]) => (
            <Focusable key={g} className={`chip sm${shown(g) ? ' on' : ''}`} onEnter={() => flip(g)} testId={`customize-${g}`} selected={shown(g)} label={`${t}: ${shown(g) ? 'shown' : 'hidden'}`}>{shown(g) ? '✓ ' : ''}{t}</Focusable>
          ))}
        </FocusSection>
      )}
      {!v2 && <div aria-hidden="true" ref={navTop} />}
      {!v2 && (
        <div className="s4-nav">
          {tabsEl}
          {tab === 'scores' && <DayStrip offset={offset} setOffset={(d) => { setOffset(d); setCap(CARD_CAP); }} />}
        </div>
      )}
      <div className="lg-body s4-body">
        {tab === 'scores' && v2 && <LeagueGames league={league} today={sb.data?.games ?? (sb.error ? [] : undefined)} hide={hide} open={open} onNow={setGamesNow} guide={guide.data} />}
        {tab === 'scores' && !v2 && (sb.error && !sb.data ? <ErrorNote error={sb.error} retry={sb.reload} /> : !sb.data ? <SkeletonRows n={6} tall /> : (
          <>
            {offset === 0 && shown('timeline') && <div className="s4-bleed"><SportsTimeline channels={guide.data} rec={rec.data} scope={{ label: league.short, league, broadcasts: todays.map((g) => g.broadcast) }} title="Watch" liveGames={live.length} reload={() => { guide.reload(); rec.reload(); }} idPrefix="LGT" /></div>}
            <div className="s4-ov">
              <div className="s4-ov-main">
                {offset === 0 && feature && league.kind === 'match' && <FeaturedGame league={league} g={feature} hide={hide} channels={channels} />}
                {!games.length ? (
                  <p className="empty lg-empty" data-testid="sports-empty">No {league.short} {noun} on {offset === 0 ? 'today' : fmtDate(`${date}T12:00:00`, { weekday: 'long', month: 'short', day: 'numeric' })}. Try another day.</p>
                ) : sections(offset === 0 && feature && league.kind === 'match' ? games.filter((g) => g !== feature) : games)}
              </div>
              {shown('standings') && st.data && st.data.groups.length > 0 && (
                <aside className="lg-block lg-side s4-ov-side" data-testid="scores-standings">
                  <h2 className="lg-h">{rankingKind(league) ? 'Rankings' : 'Standings'}</h2>
                  <MiniTable data={st.data} league={league} />
                  <Focusable className="chip sm lg-more" onEnter={() => pick('standings')} focusKey="LG-fulltable">Full table</Focusable>
                </aside>
              )}
            </div>
            {offset === 0 && shown('channels') && carriers.length > 0 && <ChannelChips league={league} items={carriers} onAir={onAir} />}
          </>
        ))}
        {tab === 'standings' && v2 && (
          <LeagueStats league={league} st={{ data: st.data, error: st.error, reload: st.reload, on: hasStandings }} boards={boards} favs={favs} toggle={toggle}
            reps={reps} rep={view} setRep={setStView} bracket={{ loading: wide.loading && !wide.data, rounds }} hide={hide} />
        )}
        {tab === 'standings' && !v2 && (() => {
          // v1: the table, and the bracket of a knockout stage
          const views = reps.filter((v) => v !== 'picture');
          return (
            <>
              {views.length > 1 && (
                <FocusSection focusKey="LG-stview" className="s4-cats" row>
                  {views.map((v) => (
                    <Focusable key={v} focusKey={`LG-stview-${v}`} className={`chip${view === v ? ' on' : ''}`} selected={view === v} onEnter={() => setStView(v)} testId={`stview-${v}`}>{v === 'table' ? label.standings : 'Bracket'}</Focusable>
                  ))}
                </FocusSection>
              )}
              {wantBracket ? (wide.loading && !wide.data ? <SkeletonRows n={4} tall /> : <BracketView rounds={rounds} leagueId={league.id} hide={hide} />)
                : st.error && !st.data ? <ErrorNote error={st.error} retry={st.reload} /> : st.data ? <StandingsView data={st.data} league={league} favs={favs} toggle={toggle} /> : <SkeletonRows n={6} />}
            </>
          );
        })()}
        {tab === 'leaders' && boards.length > 0 && leadersEl}
        {tab === 'news' && (news.data?.length ? <NewsBlock items={news.data} prefix="NEWS" variant="full" /> : <p className="empty lg-empty">{news.error && !news.data ? 'Headlines aren’t loading right now. Try again in a moment.' : news.data ? 'No headlines right now.' : 'Loading headlines…'}</p>)}
      </div>
      <Detail g={game} league={league} hide={hide} favs={favs} toggle={toggle} onClose={() => setGame(null)} />
    </div>
  );
}

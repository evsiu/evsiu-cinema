// One full page per league. Masthead (name, live pills, tools) -> sticky tabs (+ the day strip on Scores) -> the tab body.
// Overview leads with the featured game and today's games beside a standings panel, then Watch, Leaders and Headlines;
// Scores, Standings, Leaders and News give each its own room. Data: ESPN through the BFF (getScoreboard / getStandings /
// getSportsLeaders / getSportsNews); nothing is stored. Design notes: docs/sports-hub-league-design.md.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { channelsForLeague, leagueById, leagueTheme, teamKey, type League, type LeagueLeaders, type SportGame, type SportNewsItem, type SportSide } from '../../../shared/sports';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { DEFAULT_SPORTS_VIEW } from '../../../shared/types';
import { leagueMark, margin } from '../../../shared/sports-live';
import { capSections, sectionGames } from '../../../shared/sports-ui';
import { addDays, Detail, GameCard, StandingsView, ymd } from './sportsHub';
import { ChannelChips, DayStrip, FeaturedGame, LeaderBoardPanel, LeaderTeaser, MiniTable, NewsBlock } from './leagueParts';
import { SkeletonRows } from './sportsLive';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports3.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import { usePageState, usePageStateOf } from '../nav/restore';

type Tab = 'overview' | 'scores' | 'standings' | 'leaders' | 'news';
const CARD_CAP = 24; // game cards mounted at once on Scores (a college Saturday has 60+)

export function LeaguePage() {
  const { id = '' } = useParams();
  const league = leagueById(id);
  if (!league) return <div className="page"><p className="empty">That league isn’t covered here.</p></div>;
  return <LeagueBody key={league.id} league={league} />;
}

function LeagueBody({ league }: { league: League }) {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const theme = leagueTheme(league.id);
  const hide = settings.spoilerFree;
  // hide-by-exclusion, per profile (saved with the settings): a group added later shows by default
  const sv = settings.sportsView ?? DEFAULT_SPORTS_VIEW;
  const gkey = (g: string) => `${league.id}.overview.${g}`;
  const shown = (g: string) => !sv.hidden.includes(gkey(g));
  const flip = (g: string) => setSettings({ ...settings, sportsView: { ...sv, hidden: shown(g) ? [...sv.hidden, gkey(g)] : sv.hidden.filter((k) => k !== gkey(g)) } });
  const [custom, setCustom] = useState(false);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const [tab, setTab] = usePageStateOf<Tab>('tab', 'overview');
  const [offset, setOffset] = usePageState('offset', 0, true);
  const [cap, setCap] = useState(CARD_CAP);
  const [leaderIx, setLeaderIx] = usePageState('leaderIx', 0, true);
  const [game, setGame] = useState<SportGame | null>(null);
  const date = ymd(addDays(offset));
  const today = ymd(addDays(0));
  const sb = useData(() => source.getScoreboard(league.id, date), [league.id, date, profile?.id], `sb:${league.id}:${date}`);
  const todayBoard = useData(() => (date === today ? Promise.resolve(undefined) : source.getScoreboard(league.id, today)), [league.id, date, today, profile?.id], date === today ? undefined : `sb:${league.id}:${today}`);
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [], 'live:guide:sports');
  // the DVR list is only for the Watch rail, which only the overview shows
  const wantRec = tab === 'overview' && shown('timeline');
  const rec = useData(() => (wantRec ? source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData) : Promise.resolve(undefined)), [wantRec], wantRec ? 'live:recordings' : undefined);
  const st = useData(() => (league.standings ? source.getStandings(league.id) : Promise.resolve(undefined)), [league.id, profile?.id], league.standings ? `st:${league.id}` : undefined);
  const leaders = useData<LeagueLeaders | undefined>(() => source.getSportsLeaders(league.id).catch(() => undefined), [league.id, profile?.id], `ld:${league.id}`);
  const news = useData(() => source.getSportsNews(league.id).catch(() => [] as SportNewsItem[]), [league.id, profile?.id], `news:${league.id}`);
  const games = useMemo(() => sb.data?.games ?? [], [sb.data]);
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
  useEffect(() => {
    if (!liveNow) return;
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [liveNow, refresh]);
  useInitialFocus('LG-tab-overview', [league.id]);
  const toggle = useCallback((s: SportSide) => {
    const k = teamKey(league.id, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  }, [league.id, favs, settings, setSettings]);
  const open = useCallback((g: SportGame) => (g.sides && league.kind === 'match' ? nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`) : setGame(g)), [league, nav]);
  const boards = leaders.data?.boards ?? [];
  const tabs: Tab[] = ['overview', 'scores', ...(league.standings ? (['standings'] as Tab[]) : []), ...(boards.length ? (['leaders'] as Tab[]) : []), 'news'];
  const label: Record<Tab, string> = { overview: 'Overview', scores: league.kind === 'field' ? 'Results' : 'Scores', standings: 'Standings', leaders: 'Leaders', news: 'News' };
  const noun = league.kind === 'field' ? 'events' : 'games';
  const pick = (t: Tab) => { setTab(t); setCap(CARD_CAP); };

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

  return (
    <div className="page league-page lm sx2" data-testid="league-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <header className="lm-head">
        <span className="lm-mark" aria-hidden="true">{leagueMark(league.short)}</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
            <Icon name="back" size={16} /> All sports
          </Focusable>
          <div className="lm-title">
            <small className="lg-kicker">{league.group}{theme.tagline ? ` · ${theme.tagline}` : ''}</small>
            <h1>{league.name}</h1>
          </div>
          <FocusSection focusKey="LG-tools" className="lm-tools" row>
            {live.length > 0 && <Focusable className="lg-pill live" onEnter={() => setPill(pill === 'live' ? null : 'live')} testId="pill-live" selected={pill === 'live'} label={`${live.length} live now. Show which`}><i className="sg-dot" /> {live.length} live now</Focusable>}
            {todays.length > 0 && <Focusable className="lg-pill" onEnter={() => setPill(pill === 'today' ? null : 'today')} testId="pill-today" selected={pill === 'today'} label={`${todays.length} ${noun} today. Show which`}>{todays.length} {todays.length === 1 ? noun.replace(/s$/, '') : noun} today</Focusable>}
            {league.id === 'f1' && (
              <Focusable className="chip lg-f1" onEnter={() => nav('/sports/f1')} testId="league-f1" label="Season analytics">
                <Icon name="sports" size={16} /> Season analytics
              </Focusable>
            )}
            <Focusable className="chip icon lg-custom" onEnter={() => setCustom((v) => !v)} testId="customize-toggle" selected={custom} label="Customize which sections show on this page">
              <Icon name="settings" size={18} />
              <span className="sp-tool-label">Customize</span>
            </Focusable>
            <Focusable className="chip icon lg-spoil" onEnter={() => setSettings({ ...settings, spoilerFree: !settings.spoilerFree })} testId="spoiler-toggle" selected={!settings.spoilerFree} label={settings.spoilerFree ? 'Scores hidden. Show scores' : 'Scores shown. Hide scores'}>
              <Icon name="eye" size={18} />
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
                  <span className={`lg-pl-s${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'pre' ? new Date(g.start).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Final'}</span>
                </Focusable>
              </li>
            ))}
          </ul>
        )}
      </header>
      {custom && tab === 'overview' && (
        <FocusSection focusKey="LG-custom" className="lg-custom-panel" row testId="customize-panel">
          <small>Show on {league.short} overview (saved to your profile)</small>
          {([['timeline', 'Watch'], ['channels', 'Channels'], ['standings', 'Standings'], ['leaders', 'Season leaders'], ['headlines', 'Headlines']] as const).map(([g, t]) => (
            <Focusable key={g} className={`chip sm${shown(g) ? ' on' : ''}`} onEnter={() => flip(g)} testId={`customize-${g}`} selected={shown(g)} label={`${t}: ${shown(g) ? 'shown' : 'hidden'}`}>{shown(g) ? '✓ ' : ''}{t}</Focusable>
          ))}
        </FocusSection>
      )}
      <div className="s4-nav">
        <FocusSection focusKey="LG-tabs" className="sg-seg glass-seg s4-tabs" row>
          {tabs.map((t) => (
            <Focusable key={t} focusKey={`LG-tab-${t}`} className={`seg${t === tab ? ' on' : ''}`} onEnter={() => pick(t)} testId={`league-tab-${t}`} selected={t === tab}>
              {label[t]}
            </Focusable>
          ))}
        </FocusSection>
        {tab === 'scores' && <DayStrip offset={offset} setOffset={(d) => { setOffset(d); setCap(CARD_CAP); }} />}
      </div>
      <div className="lg-body s4-body">
        {tab === 'overview' && (
          <>
            <div className="s4-ov">
              <div className="s4-ov-main">
                {sb.error && !sb.data ? <ErrorNote error={sb.error} retry={sb.reload} /> : !sb.data ? <SkeletonRows n={4} tall /> : (
                  <>
                    {feature && league.kind === 'match' && <FeaturedGame league={league} g={feature} hide={hide} channels={channels} />}
                    <section className="lg-block">
                      <h2 className="lg-h">{live.length ? 'On now & today' : 'Today'}{todays.length > 0 && <small>{todays.length}</small>}</h2>
                      {!todays.length ? (
                        <p className="empty lg-empty" data-testid="sports-empty">No {league.short} {noun} today. Open {label.scores} for another day.</p>
                      ) : (
                        <>{grid(todays.filter((g) => g !== feature || league.kind !== 'match').slice(0, 6))}{todays.length > 7 && <Focusable className="chip sm lg-more" onEnter={() => pick('scores')}>All {todays.length} on {label.scores}</Focusable>}</>
                      )}
                    </section>
                  </>
                )}
              </div>
              {shown('standings') && st.data && st.data.groups.length > 0 && (
                <aside className="lg-block lg-side s4-ov-side">
                  <h2 className="lg-h">Standings</h2>
                  <MiniTable data={st.data} league={league} />
                  <Focusable className="chip sm lg-more" onEnter={() => pick('standings')}>Full table</Focusable>
                </aside>
              )}
            </div>
            {shown('timeline') && <div className="s4-bleed"><SportsTimeline channels={guide.data} rec={rec.data} scope={{ label: league.short, league, broadcasts: todays.map((g) => g.broadcast) }} title="Watch" liveGames={live.length} reload={() => { guide.reload(); rec.reload(); }} idPrefix="LGT" /></div>}
            {shown('channels') && carriers.length > 0 && <ChannelChips league={league} items={carriers} onAir={onAir} />}
            {shown('leaders') && boards.length > 0 && (
              <section className="lg-block">
                <h2 className="lg-h">Season leaders {boards.length > 3 && <Focusable className="chip sm lg-more lg-h-more" onEnter={() => pick('leaders')}>All {boards.length}</Focusable>}</h2>
                <FocusSection focusKey="LG-leaders-ov" className="s4-lts" row>
                  {boards.slice(0, 3).map((b, i) => <LeaderTeaser key={b.key} b={b} k={`LG-LD-${i}`} onOpen={() => { setLeaderIx(i); pick('leaders'); }} />)}
                </FocusSection>
              </section>
            )}
            {shown('headlines') && news.data && news.data.length > 0 && (
              <section className="lg-block">
                <h2 className="lg-h">Headlines <Focusable className="chip sm lg-more lg-h-more" onEnter={() => pick('news')}>More news</Focusable></h2>
                <NewsBlock items={news.data} prefix="LGN" variant="brief" />
              </section>
            )}
          </>
        )}
        {tab === 'scores' && (sb.error && !sb.data ? <ErrorNote error={sb.error} retry={sb.reload} /> : !sb.data ? <SkeletonRows n={6} tall /> : !games.length ? (
          <p className="empty lg-empty" data-testid="sports-empty">No {league.short} {noun} on {offset === 0 ? 'today' : new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}. Try another day.</p>
        ) : <>{sections(games)}{st.data && st.data.groups.length > 0 && (
          <section className="lg-block sx-foot" data-testid="scores-standings">
            <h2 className="lg-h">Standings <Focusable className="chip sm lg-more lg-h-more" onEnter={() => pick('standings')}>Full table</Focusable></h2>
            <MiniTable data={st.data} league={league} limit={5} />
          </section>
        )}</>)}
        {tab === 'standings' && (st.error && !st.data ? <ErrorNote error={st.error} retry={st.reload} /> : st.data ? <StandingsView data={st.data} league={league} favs={favs} toggle={toggle} /> : <SkeletonRows n={6} />)}
        {tab === 'leaders' && boards.length > 0 && (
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
        )}
        {tab === 'news' && (news.data?.length ? <NewsBlock items={news.data} prefix="NEWS" variant="full" /> : <p className="empty lg-empty">No headlines right now.</p>)}
      </div>
      <Detail g={game} league={league} hide={hide} favs={favs} toggle={toggle} onClose={() => setGame(null)} />
    </div>
  );
}

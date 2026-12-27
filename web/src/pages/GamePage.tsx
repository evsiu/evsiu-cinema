// A game, redesigned (round 43): team-tinted split-gradient scoreboard with huge numerals, a sticky tab bar, and an Overview that
// adapts to the game's state (before: countdown, predictor, odds strip, form, head to head, players to watch; live: last play,
// win-probability chart with scoring markers you can scrub, line score; final: recap, win probability, top performers as cutout
// cards). Every panel exists only if the data does. Spoiler-free keeps its exact rules: with scores hidden no score, play, box score,
// win probability, line score or performer line is rendered for a game that has started.
import { registerAhead } from '../data/pages';
import { usePageTitle } from '../app/pageTitle';
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { gameState } from '../../../shared/game-state';
import { addIntent, hasIntent, matchProgram, removeIntent } from '../app/pendingRec';
import { imgUrl } from '../components/imgUrl';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ShotMap } from '../components/ShotMap';
import { LiveVenue } from '../components/VenueScene';
import { LivePitches } from '../components/PitchZone';
import { BaseballModule, FootballModule, HockeyModule, SoccerModule } from '../components/sportModules';
import { LiveRail } from '../components/SportsTimeline';
import { ErrorNote, Spinner } from '../components/ui';
import { GameHeroArt, PlayerOfGameCard } from '../components/sportsArt';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { LiveBeam } from '../fx/Libs';
import { oddsVisible } from '../../../shared/odds';
import { leagueById, teamKey, type GameDetail, type SportSide } from '../../../shared/sports';
import { Badge } from './sportsHub';
import { BoxScore, countdown, KeyPlays, Linescore, LiveNow, MatchupPanel, MirrorBars, nick, pairColors, Performers, PlaysPanel, rgba, startWord, useNow, WinProbChart } from './gameParts';
import '../styles/sports.css';
import '../styles/sports-game.css';
import '../styles/venue.css';
import { usePageStateOf } from '../nav/restore';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import { Roll } from '../components/Roll';
import { VenueWeather } from '../components/weather/VenueWeather';
import LiveDock from '../components/LiveDock';
import { BBBox, BBZones, FBDrives, FBField, FBLeaders, FBScoring, Later, LeadTracker, LineMovement, MatchRail, QuarterBars } from '../components/b4Lazy';
import { useLiveRefresh } from './useLiveRefresh';
import { ModelsPanel } from './gameModels';
import { WatchReplay } from './WatchReplay';
import { fadeSwap } from '../nav/pageFade';
import { fmtDate } from '../../../shared/date-format';

/**
 * Record a game that has not been played yet: finds the airing in the guide (a programme starting within 45 min of the game whose
 * title names a team), schedules it, and turns into "Cancel recording" once scheduled. When the guide does not carry it (yet), say so.
 */
function RecordGame({ g, away, home }: { g: GameDetail['game']; away: SportSide; home: SportSide }) {
  const { source, toast } = useApp();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [timer, setTimer] = useState<{ id: string; title: string } | null>(null);
  const [checked, setChecked] = useState(false);
  const find = async () => {
    const [guide, rec] = await Promise.all([source.getLiveGuide({ hours: 36, sports: true }), source.getRecordings().catch(() => null)]);
    const p = matchProgram(guide, words, g.start);
    return p ? { p, sched: rec?.scheduled.find((x) => x.programId === p.id) } : null;
  };
  const words = [away.name, home.name, nick(away.name), nick(home.name)];
  const [wait, setWait] = useState(() => hasIntent(g.id));
  useEffect(() => {
    let live = true;
    void find().then((m) => { if (live) { if (m?.sched) setTimer({ id: m.sched.id, title: m.p.title }); setChecked(true); } }).catch(() => live && setChecked(true));
    return () => { live = false; };
  }, [g.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async () => {
    setBusy(true);
    try {
      if (wait && !timer) {
        removeIntent(g.id);
        setWait(false);
        toast('Won’t record this game', 'ok');
        return;
      }
      if (timer) {
        await source.cancelRecording(timer.id);
        setTimer(null);
        toast(`Cancelled the recording of ${timer.title}`, 'ok');
        return;
      }
      const m = await find();
      if (!m) {
        addIntent({ gameId: g.id, words, start: g.start, label: `${away.short} @ ${home.short}` });
        setWait(true);
        toast('Not in the guide yet — it will be recorded as soon as a channel lists it.', 'ok', { label: 'See the list', run: () => nav('/live/recordings') });
        return;
      }
      const t = await source.record(m.p.id);
      setTimer({ id: t.id, title: m.p.title });
      toast(`Recording ${m.p.title}`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Couldn’t change the recording', 'err');
    } finally {
      setBusy(false);
    }
  };
  if (g.state !== 'pre') return null;
  return (
    <Focusable className={`chip sm gp-rec${timer || wait ? ' on' : ''}`} onEnter={() => !busy && void act()} testId="game-record" label={timer ? 'Cancel the recording of this game' : wait ? 'Stop waiting to record this game' : 'Record this game'} selected={!!timer || wait}>
      <i className="rec-dot" aria-hidden="true" /> {busy ? '…' : timer ? 'Scheduled · cancel' : wait ? 'Will record · cancel' : checked ? 'Record this game' : 'Record'}
    </Focusable>
  );
}

/** market data (lines, predictor, win probability) is opt-in: off by default, never for a kids profile, never while scores are hidden */
const marketOf = (s: { sportsOdds?: boolean; sportsWinProb?: boolean; spoilerFree?: boolean }, kids: boolean | undefined) => ({ odds: oddsVisible({ oddsOn: s.sportsOdds, kids, hideScores: s.spoilerFree }, 'odds'), prob: oddsVisible({ probOn: s.sportsWinProb, kids, hideScores: s.spoilerFree }, 'prob') });
registerAhead('/sports/game/', (source, rest) => {
  const [lid = '', id = ''] = rest.split('/').map(decodeURIComponent);
  void source.getGameDetail(lid, id, marketOf(source.getSettings(), source.currentProfile()?.isKids));
});

export function GamePage() {
  const { league: lid = '', id = '' } = useParams();
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const league = leagueById(lid);
  const market = marketOf(settings, profile?.isKids);
  const { data, error, reload } = useData(() => source.getGameDetail(lid, id, market), [lid, id, profile?.id, market.odds, market.prob], `game:${lid}:${id}:${market.odds ? 'o' : ''}${market.prob ? 'p' : ''}`);
  usePageTitle(data?.game.name);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  // "Show this game's score" is for this game and this visit only: the setting stays as it is, so every other game stays hidden
  const gameKey = `${lid}/${id}`;
  const [revealed, setRevealed] = useState('');
  const reveal = revealed === gameKey;
  const hide = settings.spoilerFree && !reveal && data?.game.state !== 'pre';
  type GTab = 'overview' | 'plays' | 'box' | 'shots';
  const [tabSel, setTab] = usePageStateOf<GTab>('tab', 'overview', true);
  const [more, setMore] = useState(false);
  const state = data ? gameState(data.game) : undefined;
  // when the current data arrived: the venue overlay's accuracy gate refuses a feed that has gone stale
  const [fetchedAt, setFetchedAt] = useState(0);
  useEffect(() => { if (data) setFetchedAt(Date.now()); }, [data]);
  const now = useNow(state === 'pre' ? 20_000 : 60_000, state === 'pre');
  useInitialFocus(data ? 'GP-back' : null, [!!data]);
  // a game in progress refreshes itself (R5: shared/sports.ts LIVE_REFRESH_MS)
  useLiveRefresh(state === 'in', reload);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (error && !data) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  // one state for the whole page: a game whose own status line says Final is finished, whatever else the feed claims (LIVE and Final together)
  const g = state === data.game.state ? data.game : { ...data.game, state: state! };
  const [away, home] = g.sides ?? [];
  if (!away || !home) return <ErrorNote error={new Error('No details for this game')} retry={() => nav('/sports')} />;
  const [ca, ch] = pairColors(away, home);
  // the page is tabs, not one long scroll: only the panels this game has data for get a tab
  // (at most four: Summary, Box, Plays, Shots. Team stats live in the Summary)
  const tabs: [GTab, string][] = [['overview', 'Summary']];
  if (data.boxscore && !hide) tabs.push(['box', 'Box score']);
  if (data.timeline && !hide) tabs.push(['plays', g.state === 'pre' ? 'Key events' : 'Plays']);
  if (data.shots && !hide && g.state !== 'pre') tabs.push(['shots', data.shots.kind === 'baseball' ? 'Spray chart' : 'Shot map']);
  const tab = tabs.some(([k]) => k === tabSel) ? tabSel : 'overview';
  const toggle = (s: SportSide) => {
    const k = teamKey(lid, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k); else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  };
  const sport = league.sport;
  const cd = g.state === 'pre' ? countdown(g.start, now) : null;
  const when = fmtDate(g.start, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const side = (s: SportSide, align: 'l' | 'r', c: string) => {
    const on = favs.has(teamKey(lid, s.teamId) ?? '-');
    const win = !hide && s.winner;
    return (
      <div className={`gm-side ${align}${win ? ' win' : ''}${!hide && g.state === 'post' && !s.winner ? ' lose' : ''}`}>
        <Focusable as="div" className="gm-teamlink" onEnter={() => s.teamId && nav(`/sports/team/${encodeURIComponent(lid)}/${encodeURIComponent(s.teamId)}`)} testId={`team-link-${s.teamId}`} label={`${s.name} team page`}>
          <Badge s={s} size={112} league={lid} />
          <b>{s.name}</b>
        </Focusable>
        {s.record && !hide && <small>{s.record}</small>}
        {g.state !== 'pre' && <strong className="gm-score" style={win ? { boxShadow: `0 4px 0 -0px #${c}` } : undefined}>{hide ? '\u00b7' : <Roll value={s.score ?? ''} />}</strong>}
        <Focusable className="chip sm" onEnter={() => toggle(s)} testId={`follow-${s.teamId}`} selected={on}>
          <Icon name={on ? 'check' : 'plus'} size={14} /> {on ? 'Following' : 'Follow'}
        </Focusable>
      </div>
    );
  };
  const nets = data.info.broadcasts ?? (g.broadcast ? [g.broadcast] : []);
  const statePill = g.state === 'in'
    ? <LiveBeam inline><span className="gm-state live"><i className="gm-pulse" />LIVE</span></LiveBeam>
    : g.state === 'post' ? <span className="gm-state">FINAL</span> : <span className="gm-state soon">{startWord(sport)}</span>;
  const clockLine = g.state === 'pre' ? when : hide && g.state === 'in' ? 'In progress' : g.detail;
  const ov = {
    recap: data.recap && !hide,
    matchup: !!data.matchup || (market.odds && !!data.odds) || (market.prob && !!data.winProbSeries?.predictor),
    live: !!data.live && g.state === 'in' && !hide,
    wp: !!data.winProb && !hide && market.prob,
    // the BFF's own estimates (sent only with the win-probability switch on, never to kids); once a game started, only with scores shown
    models: !!data.models && market.prob && (g.state === 'pre' || !hide),
    ls: !!data.periods && !hide,
    perf: !!data.leaders && !(hide && g.state !== 'pre'),
    stats: !!data.stats && (g.state === 'pre' || !hide),
    plays: !!data.timeline && !hide && g.state !== 'pre',
    // the sport's own centrepiece (diamond, drive chart, shot map, shots on goal): only for a game that has started and only with scores shown
    centre: !hide && g.state !== 'pre',
    // batch 4: the score track (lead tracker), period bars, shot zones, football field / drives / leaders / scoring; every one needs scores shown and a started game
    track: !!data.track && !hide && g.state !== 'pre' && (sport === 'basketball' || sport === 'football'),
    quarters: !!data.periods && !hide && g.state !== 'pre' && ['basketball', 'football', 'baseball', 'hockey', 'soccer', 'rugby', 'rugby-league'].includes(sport),
    rail: !hide && g.state !== 'pre' && (sport === 'soccer' || sport === 'rugby' || sport === 'rugby-league') && !!data.timeline?.length,
    // line movement rides the same gate as the odds strip: profile switch on, adult profile, scores shown (market.odds), and the feed must carry an opening line
    move: market.odds && !!data.odds?.movement,
    zones: sport === 'basketball' && data.shots?.kind === 'basketball' && !hide && g.state !== 'pre',
    fbField: sport === 'football' && !hide && g.state !== 'pre' && (!!data.ball || (data.drives?.length ?? 0) >= 2),
    fbDrives: sport === 'football' && !hide && g.state !== 'pre' && (data.drives?.length ?? 0) >= 4,
    fbLeaders: sport === 'football' && !!data.boxscore && !hide && g.state !== 'pre',
    fbScoring: sport === 'football' && !!data.timeline?.length && !hide && g.state !== 'pre',
  };
  return (
    <div className="page game-page sx2" data-testid="game-page">
      <LiveDock />
      <header className="gm-hero" style={{ ['--ca' as string]: `#${ca}`, ['--ch' as string]: `#${ch}`, ['--ca7' as string]: rgba(ca, 0.72), ['--ch7' as string]: rgba(ch, 0.72), ['--ca2' as string]: rgba(ca, 0.2), ['--ch2' as string]: rgba(ch, 0.2) }}>
        {imgUrl(away.logo) && <img className="gm-wm l" src={imgUrl(away.logo)} alt="" aria-hidden="true" />}
        {imgUrl(home.logo) && <img className="gm-wm r" src={imgUrl(home.logo)} alt="" aria-hidden="true" />}
        <div className="gm-bar">
          <Focusable className="chip sm gm-back" focusKey="GP-back" onEnter={() => nav(`/sports/league/${encodeURIComponent(league.id)}`)} testId="game-back"><Icon name="back" size={16} /> {league.short}</Focusable>
          <RecordGame g={g} away={away} home={home} />
          {g.state === 'post' && <WatchReplay req={{ league: league.id, id: g.id, start: g.start, name: g.name, sides: [away.name, home.name] }} />}
        </div>
        <div className="gm-board">
          {side(away, 'l', ca)}
          <div className="gm-mid">
            {statePill}
            {cd ? <><strong className="gm-count" data-testid="game-countdown">{cd.big}</strong><span className="gm-clockline">{cd.small}{' \u00b7 '}{when}</span></> : (g.state === 'post' && clockLine.trim().toLowerCase() === 'final' ? null : <strong className="gm-clockline big">{clockLine}</strong>)}
            {g.venue && <small>{g.venue}</small>}
            {nets.length > 0 && <span className="gm-nets">{nets.map((n) => <i key={n}>{n}</i>)}</span>}
          </div>
          {side(home, 'r', ch)}
        </div>
        <GameHeroArt d={data} away={away} home={home} sport={sport} hide={!!hide} />
      </header>
      <div className="gm-body">
        <LiveRail scope={{ label: `${away.short} @ ${home.short}`, words: [away.name, home.name, nick(away.name), nick(home.name)], broadcasts: g.state === 'in' ? [g.broadcast] : [] }} title="Watch this game" hideWhenEmpty idPrefix="GPT" />
        <div className="gm-tabs-wrap">
          <div className="gx-strip" data-testid="game-strip" aria-label={hide ? `${away.short} at ${home.short}` : `${away.short} ${away.score ?? ''}, ${home.short} ${home.score ?? ''}, ${clockLine}`}>
            <span className={`gx-t${!hide && away.winner ? ' win' : ''}`} style={{ borderColor: `#${ca}` }}><Badge s={away} size={34} league={lid} />{away.short}{g.state !== 'pre' && <b>{hide ? '\u00b7' : <Roll value={away.score ?? ''} />}</b>}</span>
            <span className={`gx-mid${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' ? <i className="gm-pulse" /> : null}{clockLine}</span>
            <span className={`gx-t r${!hide && home.winner ? ' win' : ''}`} style={{ borderColor: `#${ch}` }}>{g.state !== 'pre' && <b>{hide ? '\u00b7' : <Roll value={home.score ?? ''} />}</b>}{home.short}<Badge s={home} size={34} league={lid} /></span>
          </div>
          {tabs.length > 1 && (
            <FocusSection focusKey="GP-tabs" className="gm-tabs" row testId="gp-tabs">
              {tabs.map(([k, label]) => (
                <Focusable key={k} focusKey={`GP-tab-${k}`} className={`chip${tab === k ? ' on' : ''}`} selected={tab === k} onEnter={() => fadeSwap(() => setTab(k))} testId={`gp-tab-${k}`}>{label}</Focusable>
              ))}
            </FocusSection>
          )}
        </div>
        {hide && g.state !== 'pre' && (
          <p className="gm-note" data-testid="spoiler-note">
            Scores are hidden.{' '}
            <Focusable className="chip sm" focusKey="GP-reveal" onEnter={() => setRevealed(gameKey)} testId="game-reveal"><Icon name="eye" size={14} /> Show this game’s score</Focusable>
          </p>
        )}
        {settings.spoilerFree && reveal && g.state !== 'pre' && (
          <p className="gm-note" data-testid="revealed-note">
            Shown for this game only.{' '}
            <Focusable className="chip sm" focusKey="GP-reveal" onEnter={() => setRevealed('')} testId="game-hide"><Icon name="eyeOff" size={14} /> Hide again</Focusable>
          </p>
        )}
        {tab === 'overview' && (
          <div className="gm-ov">
            <PlayerOfGameCard d={data} sport={sport} away={away} home={home} hide={!!hide} />
            {ov.recap && <p className="gm-recap"><b>{data.recap!.headline}</b>{data.recap!.summary ? ` ${data.recap!.summary}` : ''}</p>}
            <div className="gm-cols">
              <div className="gm-col main">
                {ov.live && <LiveNow d={data} />}
                {ov.live && <LiveVenue detail={data} league={lid} gameId={id} fetchedAt={fetchedAt} spoilerFree={!!hide} prefs={settings.sportsView} variant="panel" />}
                {ov.live && <LivePitches detail={data} league={lid} gameId={id} fetchedAt={fetchedAt} spoilerFree={!!hide} prefs={settings.sportsView} variant="panel" />}
                {ov.centre && <BaseballModule d={data} />}
                {ov.centre && <FootballModule d={data} />}
                {ov.centre && <SoccerModule d={data} />}
                {ov.centre && <HockeyModule d={data} />}
                {ov.matchup && <MatchupPanel d={data} hide={hide} showOdds={market.odds} showProb={market.prob} />}
                {ov.move && <Later h={10}><LineMovement d={data} /></Later>}
                {ov.fbField && <Later h={8}><FBField d={data} /></Later>}
                {ov.fbDrives && <Later h={14}><FBDrives d={data} /></Later>}
                {ov.models && <ModelsPanel d={data} />}
                {ov.wp && <WinProbChart d={data} />}
                {ov.track && <Later h={26}><LeadTracker d={data} /></Later>}
                {ov.ls && <Linescore d={data} />}
                {ov.rail && <Later h={14}><MatchRail d={data} /></Later>}
                {ov.quarters && <Later h={12}><QuarterBars d={data} /></Later>}
                {ov.plays && g.state === 'in' && sport !== 'football' && <KeyPlays d={data} kind={sport} onAll={() => setTab('plays')} />}
                {ov.zones && <Later h={20}><BBZones d={data} /></Later>}
                {ov.stats && <MirrorBars d={data} />}
              </div>
              <div className="gm-col side">
                {ov.perf && <Performers d={data} expanded={more} onMore={() => setMore(!more)} />}
                {ov.fbLeaders && <Later h={16}><FBLeaders d={data} /></Later>}
                {ov.fbScoring && <Later h={12}><FBScoring d={data} /></Later>}
                {ov.plays && g.state === 'post' && sport !== 'football' && <KeyPlays d={data} kind={sport} onAll={() => setTab('plays')} />}
              </div>
            </div>
            <section className="gm-panel gm-info">
              <h3 className="gm-h">Game info</h3>
              <VenueWeather weather={data.venue?.weather} />
              <dl>
                {data.info.venue && <><dt>Venue</dt><dd>{data.info.venue}</dd></>}
                {data.info.attendance && <><dt>Attendance</dt><dd>{data.info.attendance}</dd></>}
                {nets.length > 0 && <><dt>Watch on</dt><dd>{nets.join(', ')}</dd></>}
                {data.info.weather && <><dt>Weather</dt><dd>{data.info.weather}</dd></>}
                {!!data.info.officials?.length && <><dt>Officials</dt><dd>{data.info.officials.join(', ')}</dd></>}
              </dl>
            </section>
          </div>
        )}
        {tab === 'plays' && data.timeline && !hide && <PlaysPanel d={data} kind={sport} />}
        {tab === 'shots' && data.shots && !hide && <ShotMap data={data.shots} away={away} home={home} />}
        {tab === 'box' && data.boxscore && !hide && (sport === 'basketball' && data.boxscore[0]?.groups[0]?.columns.some((c) => c.toUpperCase() === 'PTS') ? <Later h={24}><BBBox d={data} /></Later> : <BoxScore d={data} />)}
      </div>
    </div>
  );
}

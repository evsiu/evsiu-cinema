// Sports → Home (Round 3 "Band + teams"): a scoreboard-first hub. The band on top is one glance at what is live (then what starts next),
// then your teams' games today, tonight's starts and the top stories. No video here: Watch is the place to put a game on.
// Data: `around` (today's scoreboards across the leagues you follow and the big ones), the same fetch the Leagues view and the Watch stage use.
import '../components/subtileSports';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { SlideRow } from '../components/SlideRow';
import { useSubtiles } from '../components/useSubtiles';
import { DockCounts } from '../components/LiveDock';
import { leagueById, teamKey, type SportGame, type SportSide } from '../../../shared/sports';
import { leagueMark, pickHeroes, tickerOrder, type AroundGame } from '../../../shared/sports-live';
import { Badge, StateText } from './sportsHub';
import { LeagueLogo } from '../components/sportsArt';
import { StudioLiveCard } from '../components/studioCards';
import { HubHeadlines, SkeletonRows, useNow } from './sportsLive';
import '../styles/sports-b3.css';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';

const gameHref = (a: AroundGame) => `/sports/game/${encodeURIComponent(a.league)}/${encodeURIComponent(a.game.id)}`;
const clock = (iso: string) => fmtDate(iso, { hour: 'numeric', minute: '2-digit' });

function Row({ s, g, hide, dim }: { s: SportSide; g: SportGame; hide: boolean; dim?: boolean }) {
  return (
    <div className={`b3-cr${s.winner ? ' win' : ''}${dim ? ' dim' : ''}`}>
      <Badge s={s} size={32} />
      <b>{s.short || s.name}</b>
      {g.state !== 'pre' && <strong>{hide ? '·' : s.score ?? ''}</strong>}
    </div>
  );
}

function BandCard({ a, i, hide, mine }: { a: AroundGame; i: number; hide: boolean; mine: boolean }) {
  const nav = useNavigate();
  const g = a.game;
  const hold = useSubtiles('sportGame', { league: a.league, g }, g.sides ? `${g.sides[0].name} versus ${g.sides[1].name}` : g.name);
  if (!g.sides) return null;
  const lg = leagueById(a.league);
  const lead = g.state === 'in' && !hide ? Math.max(Number(g.sides[0].score), Number(g.sides[1].score)) : -1;
  return (
    <Focusable as="div" focusKey={`HB-${i}`} extraProps={hold} className={`b3-card k-${g.state}${mine ? ' mine' : ''}`} to={gameHref(a)} onEnter={() => nav(gameHref(a))} testId={`band-${g.id}`} label={`${g.sides[0].name} versus ${g.sides[1].name}`}>
      <div className="b3-card-h">
        <span className="b3-k" title={mine ? 'One of your teams' : undefined}>{lg ? <LeagueLogo league={a.league} size={34} /> : a.league}{mine ? <i className="b3-yours" aria-label="your team">★</i> : null}</span>
        <span className={`b3-st${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="b3-livedot" />}{g.state === 'pre' ? clock(g.start) : <StateText g={g} hide={hide} />}</span>
      </div>
      <Row s={g.sides[0]} g={g} hide={hide} dim={lead >= 0 && Number(g.sides[0].score) < lead} />
      <Row s={g.sides[1]} g={g} hide={hide} dim={lead >= 0 && Number(g.sides[1].score) < lead} />
      {airsOn(g) && <small className="b3-on">{airsOn(g)}</small>}
    </Focusable>
  );
}


/** one of your teams' games today (the followed side first) */
function MineTile({ a, i, favs, hide }: { a: AroundGame; i: number; favs: Set<string>; hide: boolean }) {
  const nav = useNavigate();
  const g = a.game;
  const hold = useSubtiles('sportGame', { league: a.league, g }, `${g.sides![0].name} versus ${g.sides![1].name}`);
  const me = g.sides!.find((s) => favs.has(teamKey(a.league, s.teamId) ?? '-')) ?? g.sides![0];
  const opp = g.sides!.find((s) => s !== me) ?? g.sides![1];
  const lg = leagueById(a.league);
  return (
    <Focusable as="div" focusKey={`HM-${i}`} extraProps={hold} className={`b3-team k-${g.state}`} to={gameHref(a)} onEnter={() => nav(gameHref(a))} testId={`mine-${g.id}`} label={`${me.name} against ${opp.name}`}>
      <span className="pe-mine-logo"><Badge s={me} size={52} league={a.league} /></span>
      <b className="b3-tn">{me.short || me.name}</b>
      <span className="b3-tk">{lg ? leagueMark(lg.short) : a.league} · vs {opp.short || opp.name}{g.state === 'in' && airsOn(g) ? ` · ${airsOn(g)}` : ''}</span>
      <span className={`b3-ts${g.state === 'in' ? ' live' : ''}`}>
        {g.state === 'in' && <i className="b3-livedot" />}
        {g.state === 'pre' ? `Today ${clock(g.start)}${airsOn(g) ? ` · ${airsOn(g)}` : ''}` : hide ? <StateText g={g} hide /> : <><StateText g={g} hide={false} /> · {me.score}–{opp.score}</>}
      </span>
    </Focusable>
  );
}

/** a game that starts later today */
function TonightRow({ a, i }: { a: AroundGame; i: number }) {
  const nav = useNavigate();
  const hold = useSubtiles('sportGame', { league: a.league, g: a.game }, `${a.game.sides![0].name} versus ${a.game.sides![1].name}`);
  return (
    <Focusable as="div" focusKey={`HT-${i}`} extraProps={hold} className="b3-trow" to={gameHref(a)} onEnter={() => nav(gameHref(a))} testId={`tonight-${a.game.id}`} label={`${a.game.sides![0].name} versus ${a.game.sides![1].name}`}>
      <b className="b3-tt">{clock(a.game.start)}</b>
      <span className="b3-tm">{a.game.sides![0].short || a.game.sides![0].name} v {a.game.sides![1].short || a.game.sides![1].name}</span>
      <small>{leagueById(a.league)?.short ?? a.league}{airsOn(a.game) ? ` · ${airsOn(a.game)}` : ''}</small>
    </Focusable>
  );
}

export function SportsHome({ around, hide, onWatch, onLeagues }: { around: AroundGame[] | undefined; hide: boolean; onWatch: () => void; onLeagues: () => void }) {
  const { settings } = useApp();
  const now = useNow();
  // the page's foot goes in once the headlines beside it are (4 s at most): drawn first, it was pushed off the bottom when they arrived
  const [newsIn, setNewsIn] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setNewsIn(true), 4000);
    return () => clearTimeout(t);
  }, []);
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const items = useMemo(() => around ?? [], [around]);
  // live first, then what starts next; on a night with neither, today's finals (so the band is never an empty box)
  const coming = useMemo(() => pickHeroes(items, favs, now, 6, 3), [items, favs, now]);
  const finals = useMemo(() => (coming.length ? [] : tickerOrder(items, favs).filter((a) => a.game.state === 'post').slice(0, 6)), [items, favs, coming]);
  const band = coming.length ? coming : finals;
  // Studio: the live games (three at most) are the hero cards; everything else in the band is an "Up next" plate
  const heroLive = useMemo(() => band.filter((a) => a.game.state === 'in').slice(0, 3), [band]);
  const upNext = useMemo(() => band.filter((a) => !heroLive.includes(a)), [band, heroLive]);
  const liveCount = items.filter((a) => a.game.state === 'in').length;
  // my teams: the followed side of each of today's games (live first, then by start)
  const mine = useMemo(() => {
    const rows = items
      .filter((a) => a.game.sides?.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-')))
      .sort((x, y) => Number(y.game.state === 'in') - Number(x.game.state === 'in') || Date.parse(x.game.start) - Date.parse(y.game.start));
    return rows.slice(0, 8);
  }, [items, favs]);
  const tonight = useMemo(() => items.filter((a) => a.game.state === 'pre' && a.game.sides && Date.parse(a.game.start) > now).sort((x, y) => Date.parse(x.game.start) - Date.parse(y.game.start)).slice(0, 4), [items, now]);
  const leagues = useMemo(() => [...new Set(items.map((a) => a.league))].map((id) => leagueById(id)).filter((l): l is NonNullable<ReturnType<typeof leagueById>> => !!l), [items]);
  if (!around) return <div className="b3-home"><SkeletonRows n={6} /></div>;
  return (
    <div className="b3-home" data-testid="sports-home">
      <section className="b3-band" data-testid="sports-band" aria-label={liveCount ? 'What is on now' : coming.length ? 'Up next' : 'Today’s results'}>
        <div className="b3-sec-h">
          <h2 className="b3-h">{liveCount > 0 ? <><i className="b3-livedot" />Live now</> : coming.length ? 'Up next' : finals.length ? 'Today’s results' : 'Up next'}</h2>
          <DockCounts />
          <FocusSection focusKey="HB-links" className="b3-links" row>
            <Focusable className="b3-link" onEnter={onWatch} testId="band-watch-all" label="Watch all live games">Watch all ›</Focusable>
          </FocusSection>
        </div>
        {heroLive.length > 0 && (
          <FocusSection focusKey="HB-band" className="st-hero-row" row testId="band-row">
            {heroLive.map((a, i) => <StudioLiveCard key={`${a.league}:${a.game.id}`} a={a} i={i} hide={hide} mine={!!a.game.sides?.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-'))} />)}
          </FocusSection>
        )}
        {upNext.length > 0 && (
          <>
            {heroLive.length > 0 && <div className="b3-sec-h st-upnext-h"><h2 className="b3-h">{upNext.every((a) => a.game.state === 'in') ? 'More live games' : upNext.every((a) => a.game.state === 'post') ? 'Today’s results' : 'Up next'}</h2></div>}
            <FocusSection focusKey="HB-next" className={`b3-band-row st-plates${heroLive.length ? '' : ' solo'}`} row testId={heroLive.length ? 'band-next-row' : 'band-row'}>
              {upNext.map((a, i) => <BandCard key={`${a.league}:${a.game.id}`} a={a} i={heroLive.length + i} hide={hide} mine={!!a.game.sides?.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-'))} />)}
            </FocusSection>
          </>
        )}
        {band.length === 0 && (
          <p className="empty b3-none" data-testid="band-empty">No games on the leagues you follow right now. Open Leagues to browse every league.</p>
        )}
      </section>
      <section className="b3-cols">
        <div className="b3-mine" data-testid="sports-mine-teams">
          <div className="b3-sec-h"><h2 className="b3-h">My teams</h2></div>
          {mine.length > 0 ? (
            <SlideRow>
              <FocusSection focusKey="HB-mine" className="b3-mine-row" row>
                {mine.map((a, i) => <MineTile key={`${a.league}:${a.game.id}`} a={a} i={i} favs={favs} hide={hide} />)}
              </FocusSection>
            </SlideRow>
          ) : (
            <p className="empty b3-none" data-testid="mine-empty">{(settings.favoriteTeams ?? []).length ? 'None of your teams plays today.' : 'Follow a team from a game or league page and its games land here.'}</p>
          )}
          <div className="b3-sec-h b3-tonight-h"><h2 className="b3-h">Tonight</h2></div>
          {tonight.length > 0 ? (
            <FocusSection focusKey="HB-tonight" className="b3-tonight" testId="band-tonight">
              {tonight.map((a, i) => <TonightRow key={`${a.league}:${a.game.id}`} a={a} i={i} />)}
            </FocusSection>
          ) : (
            <p className="empty b3-none">Nothing else starts today.</p>
          )}
        </div>
        <div className="b3-news">
          <div className="b3-sec-h"><h2 className="b3-h">Top stories</h2></div>
          <HubHeadlines leagues={leagues} onSettled={() => setNewsIn(true)} />
        </div>
      </section>
      {newsIn && (
        <FocusSection focusKey="HB-foot" className="b3-foot" row>
          <Focusable className="chip" onEnter={onLeagues} testId="home-open-leagues">Browse all leagues ›</Focusable>
        </FocusSection>
      )}
    </div>
  );
}

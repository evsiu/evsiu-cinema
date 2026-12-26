// One event of a field or card league on its own page (the Detail sheet was a modal): a golf leaderboard, a race classification,
// an MMA fight card (main event as a red / blue corner head-to-head, then main card, prelims), a tennis tournament's matches.
// Everything comes from the scoreboard game the league page already has (fields, bouts, sides); no figure is invented. With scores
// hidden, results, positions of a started event and winners are not shown. Styles: styles/sports-v2.css (.ev-*).
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ParChip, SetBars } from '../components/sportMini';
import { Cutout, FaceOff, Podium } from '../components/eventCutouts';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { channelForBroadcast, leagueById, leagueTheme, type SportGame, type SportSide } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import type { MmaBoutState, MmaCard } from '../../../shared/sports-data';
import { cardSegments } from '../../../shared/sports-game-ui';
import { fieldOrder } from '../../../shared/sports-spoilers';
import { Badge, StateText, addDays, ymd } from './sportsHub';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import '../styles/sports-b17.css';
import LiveDock from '../components/LiveDock';
import { useLiveRefresh } from './useLiveRefresh';
import { WatchReplay } from './WatchReplay';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';

/** "KO/TKO (Elbows) · R3 1:28" for a finished bout, from the core status; "" when the feed gave no method */
const resultLine = (b: MmaBoutState | undefined): string => {
  const r = b?.result;
  if (!r) return '';
  return `${r.method}${r.detail ? ` (${r.detail})` : ''}${r.round ? ` · R${r.round}${r.time ? ` ${r.time}` : ''}` : ''}`;
};

const when = (g: SportGame) => fmtDate(g.start, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Corner({ s, red, hide, done }: { s: SportSide; red: boolean; hide: boolean; done: boolean }) {
  return (
    <div className={`ev-corner ${red ? 'red' : 'blue'}${!hide && done && s.winner ? ' win' : ''}`}>
      <small>{red ? 'Red corner' : 'Blue corner'}</small>
      {s.headshot ? <Cutout s={s} h={300} /> : <Badge s={s} size={96} />}
      <b>{s.name}</b>
      {s.record && !(hide && done) && <span>{s.record}</span>}
    </div>
  );
}

export function EventPage() {
  const { league: lid = '', id = '' } = useParams();
  const [q] = useSearchParams();
  const league = leagueById(lid);
  const nav = useNavigate();
  const { source, settings } = useApp();
  const hide = settings.spoilerFree;
  const date = q.get('d') ?? ymd(addDays(0));
  const board = useData(() => source.getScoreboard(lid, date), [lid, date], `sb:${lid}:${date}`);
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [], 'live:guide:sports');
  const g = useMemo(() => board.data?.games.find((x) => x.id === id), [board.data, id]);
  // UFC round state (batch 17): live round and clock, scheduled rounds, how a finished fight ended. Its own request, so an ESPN hiccup there only drops this overlay.
  const isMma = league?.sport === 'mma';
  const mmaReq = useData(() => (isMma ? source.sx('open', { league: lid, kind: 'mma-card', id, date }).catch(() => undefined) : Promise.resolve(undefined)), [lid, id, date, isMma], isMma ? `mma:${id}:${date}` : undefined);
  const mmaAns = mmaReq.data as { available: boolean; data?: MmaCard } | undefined;
  const cardState = mmaAns?.available ? mmaAns.data : undefined;
  const live = g?.state === 'in' || (cardState?.live ?? 0) > 0;
  // R5: a live leaderboard or fight card refreshes itself (it never did for golf and racing before the Dec 2026 audit)
  const reloadLive = useCallback(() => { board.reload(); if (isMma) mmaReq.reload(); }, [board.reload, isMma, mmaReq.reload]);
  useLiveRefresh(live, reloadLive);
  const boutById = useMemo(() => new Map((cardState?.bouts ?? []).map((b) => [b.id, b])), [cardState]);
  useInitialFocus(g ? 'EV-back' : null, [!!g]);
  if (!league) return <ErrorNote error={new Error('Unknown league')} retry={() => nav('/sports')} />;
  if (board.error && !board.data) return <ErrorNote error={board.error} retry={board.reload} />;
  if (!board.data) return <Spinner />;
  if (!g) return <ErrorNote error={new Error('That event is no longer on the schedule')} retry={() => nav(`/sports/league/${encodeURIComponent(lid)}`)} />;
  const theme = leagueTheme(league.id);
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, guide.data ?? []);
  const started = g.state !== 'pre';
  const golf = league.sport === 'golf';
  const mma = league.sport === 'mma';
  const tennis = league.sport === 'tennis';
  const bouts = g.bouts ?? [];
  const main = mma ? bouts.find((b) => /main event/i.test(b.name)) ?? bouts[0] : undefined;
  const feat = tennis ? bouts.find((b) => b.state === 'in' && b.sides) ?? bouts.find((b) => b.state === 'post' && b.sides) ?? bouts.find((b) => b.sides) : undefined;
  const segs = mma ? cardSegments(bouts.filter((b) => b !== main)) : [];
  return (
    <div className={`page league-page lm sx2 ev ev-${league.sport}`} data-testid="event-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <LiveDock />
      <header className="lm-head">
        <div className="lm-row">
          <Focusable focusKey="EV-back" className="chip sm lg-back" onEnter={() => nav(`/sports/league/${encodeURIComponent(league.id)}`)} testId="event-back" label={`${league.short}`}>
            <Icon name="back" size={16} /> {league.short}
          </Focusable>
          {g.state === 'post' && <WatchReplay req={{ league: league.id, id: g.id, start: g.start, name: g.name }} />}
          <div className="lm-title">
            <small className="lg-kicker">{[g.detail && g.state !== 'pre' ? g.detail : when(g), g.venue, airsOn(g) && `On ${airsOn(g)}`].filter(Boolean).join(' · ')}</small>
            <h1>{g.name}</h1>
          </div>
          <div className="lm-tools">
            <span className={`lg-pill${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}<StateText g={g} hide={hide} /></span>
            {carrier && (
              <Focusable className="btn btn-primary" onEnter={() => nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`)} testId="event-watch" label={`Watch on ${carrier.name}`}>
                <Icon name="play" size={18} /> {g.state === 'in' ? 'Watch live' : 'Watch'}
              </Focusable>
            )}
          </div>
        </div>
      </header>
      <div className={`lg-body s4-body ev-body${g.field && (golf || league.sport === 'racing') ? ' ev-split' : ''}${main?.sides ? ' ev-split-mma' : ''}`}>
        {main?.sides && (
          <section className="ev-main sx-g2" data-testid="event-main">
            <small className="s4-kick">{main.name}{main.state === 'in' ? ' · live' : ''}</small>
            <div className="ev-vs">
              <Corner s={main.sides[0]} red hide={hide} done={main.state === 'post'} />
              <span className="ev-vsmark">VS</span>
              <Corner s={main.sides[1]} red={false} hide={hide} done={main.state === 'post'} />
            </div>
            <p className="ev-sub">{main.state === 'post' ? (hide ? 'Final' : resultLine(boutById.get(main.id)) || main.detail) : main.state === 'in' ? boutById.get(main.id)?.live ?? 'Live now' : main.detail}{boutById.get(main.id)?.rounds ? <small className="ev-rds" data-testid="event-main-rounds"> · {boutById.get(main.id)!.rounds} rounds</small> : null}</p>
          </section>
        )}
        {tennis && feat?.sides && (
          <section className="ev-main sx-g2" data-testid="event-featured">
            <small className="s4-kick">{feat.state === 'in' ? 'Live match' : feat.state === 'post' ? 'Latest result' : 'Next match'} · {feat.name}</small>
            <FaceOff a={feat.sides[0]} b={feat.sides[1]} hide={hide} done={feat.state === 'post'}
              mid={feat.state === 'pre' ? <b>{feat.detail}</b> : hide ? <b>{feat.state === 'in' ? 'Live' : 'Final'}</b> : <span className="ev-fo-sets">{[0, 1].map((k) => <span key={k}>{(feat.sides![k]!.sets ?? []).join('  ')}</span>)}<small>{feat.state === 'in' ? 'Live now' : 'Final'}</small></span>} />
          </section>
        )}
        {g.field && g.state !== 'pre' && !(hide && started) && (golf || league.sport === 'racing') && <Podium field={g.field} golf={golf} />}
        {g.field && (
          <section className="lg-block" data-testid="event-field">
            <h2 className="lg-h">{golf ? 'Leaderboard' : 'Classification'} <small>{g.field.length} {golf ? 'players' : 'entries'}</small></h2>
            <FocusSection focusKey="EV-field" className="ev-table sx-g2">
              <div className="ev-tr ev-th"><span>Pos</span><span>{golf ? 'Player' : 'Driver'}</span><span>{golf ? 'To par' : started ? 'Gap' : ''}</span></div>
              {fieldOrder(g.field, hide && started).map((f, i) => (
                <Focusable key={f.pos + f.name} as="div" focusKey={`EV-f${i}`} className={`ev-tr${f.athleteId ? ' ev-open' : ''}`} testId={`event-row-${i}`} label={`${hide && started ? '' : `${f.pos}. `}${f.name}${f.athleteId ? ', open player page' : ''}`} onEnter={() => (f.athleteId ? nav(`/sports/player/${encodeURIComponent(league.id)}/${encodeURIComponent(f.athleteId)}`) : undefined)}>
                  <b>{hide && started ? '·' : f.pos}</b>
                  <span className="ev-who"><Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={34} />{f.name}</span>
                  <em>{hide && started ? '·' : golf ? <ParChip value={f.value} /> : f.value ?? ''}</em>
                </Focusable>
              ))}
            </FocusSection>
          </section>
        )}
        {bouts.length > 0 && (mma ? segs : [{ label: tennis ? 'Matches' : 'Card', bouts }]).map((seg, si) => (
          <section key={seg.label} className="lg-block" data-testid="event-card">
            <h2 className="lg-h">{seg.label} <small>{seg.bouts.length}</small></h2>
            <FocusSection focusKey={`EV-card${si}`} className="ev-bouts">
              {seg.bouts.map((b, bi) => (
                <Focusable key={b.id} as="div" focusKey={`EV-b${si}-${bi}`} className={`ev-bout sx-g2 k-${b.state}`} testId={`event-bout-${b.id}`} onEnter={() => undefined}
                  label={`${b.sides![0].name} versus ${b.sides![1].name}`}>
                  <small className="ev-bw">{b.name}{mma && boutById.get(b.id)?.rounds ? ` · ${boutById.get(b.id)!.rounds} rounds` : ''}</small>
                  {[b.sides![0], b.sides![1]].map((s, k) => (
                    <span key={k} className={`ev-bs${!hide && b.state === 'post' && s.winner ? ' w' : ''}`}><Badge s={s} size={34} /><b>{s.name}</b>{s.record && !(hide && b.state === 'post') && <small>{s.record}</small>}</span>
                  ))}
                  <em className={b.state === 'in' ? 'live' : ''} data-testid={mma ? `event-bout-state-${b.id}` : undefined}>{b.state === 'in' ? (mma ? boutById.get(b.id)?.live ?? 'Live' : 'Live') : b.state === 'post' ? (hide ? 'Final' : tennis ? 'Final' : (mma && resultLine(boutById.get(b.id))) || b.detail) : b.detail}</em>
                  {tennis && !hide && b.state !== 'pre' && b.sides && <SetBars away={b.sides[0]} home={b.sides[1]} />}
                </Focusable>
              ))}
            </FocusSection>
          </section>
        ))}
        {mma && live && !cardState && !mmaReq.loading && <p className="ck-credit" data-testid="event-mma-note">Round-by-round state is unavailable right now. Bout results still update on the card.</p>}
        {!g.field && !bouts.length && <p className="empty lg-empty">No field or card has been published for this event yet.</p>}
      </div>
    </div>
  );
}
export default EventPage;

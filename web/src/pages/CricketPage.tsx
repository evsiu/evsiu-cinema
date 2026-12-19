// Cricket (batch 13, live state added in batch 17). Two sources behind /api/sports/open: ESPN's scoreboard header feed (kind=cricket-live: matches in play,
// stumps, scheduled and just finished, refreshed every 30 s while any is live) and Cricsheet's ball-by-ball files (kind=cricket-recent: results of recently
// added matches, daily). Each section has its own unavailable note, so one source being down never blanks the page. Scores and results are hidden with
// hide-scores; the state of a match (live, stumps, when it starts) is not a spoiler. Absent for kids profiles (the route answers 403).
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote, Spinner } from '../components/ui';
import LiveDock from '../components/LiveDock';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import type { CricketLive, CricketLiveMatch, CricketMatch } from '../../../shared/sports-data';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import '../styles/sports-b17.css';

const dayLabel = (iso: string): string => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
};
const runRate = (runs: number, balls: number): string => (balls ? ((runs * 6) / balls).toFixed(2) : '–');

function MatchCard({ m, hide }: { m: CricketMatch; hide: boolean }) {
  const maxRuns = Math.max(1, ...m.innings.map((i) => i.runs));
  const label = hide ? `${m.teams.join(' v ')}, ${m.type}. Result hidden` : `${m.teams.join(' v ')}, ${m.type}. ${m.winner ? `${m.winner} won${m.margin ? ` by ${m.margin}` : ''}` : 'No result'}`;
  return (
    <Focusable as="div" className="ck-card" testId="cricket-match" label={label}>
      <div className="ck-meta"><span>{m.type || 'Match'}</span>{m.event && <span>{m.event}</span>}{m.venue && <span>{m.venue}</span>}</div>
      {hide ? (
        <p className="ck-res">{m.teams.join(' v ')}<br /><small className="ck-credit">Result hidden (spoiler-free)</small></p>
      ) : (
        <>
          {m.innings.map((i, k) => (
            <div key={k} className="ck-inn">
              <span>{i.team}{m.winner === i.team ? ' ·' : ''} {m.winner === i.team && <em>won</em>}</span>
              <b>{i.runs}/{i.wickets}</b>
              <small>{i.overs} ov · RR {runRate(i.runs, i.balls)}</small>
            </div>
          ))}
          <div className="ck-bars" aria-hidden="true">
            {m.innings.map((i, k) => <i key={k} style={{ width: `${(i.runs / (maxRuns * m.innings.length)) * 100}%`, background: k ? '#7fb2ff' : '#ffd166' }} />)}
          </div>
          <p className="ck-res">{m.winner ? <><em>{m.winner}</em> won{m.margin ? ` by ${m.margin}` : ''}</> : 'No result'}{m.playerOfMatch ? <> · Player of the match: {m.playerOfMatch}</> : null}</p>
        </>
      )}
    </Focusable>
  );
}

const startLabel = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

function LiveCard({ m, hide }: { m: CricketLiveMatch; hide: boolean }) {
  const live = m.state === 'in';
  const label = `${m.teams.map((x) => x.name).join(' v ')}. ${live ? m.status : m.state === 'post' ? 'Finished' : `Starts ${startLabel(m.start)}`}${hide && m.state !== 'pre' ? '. Score hidden' : ''}`;
  return (
    <Focusable as="div" className={`ck-card ck-live-card k-${m.state}`} testId="cricket-live-match" label={label}>
      <div className="ck-meta"><span className={`ck-state${live ? ' live' : ''}`}>{live && <i className="sg-dot" />}{m.state === 'pre' ? 'Upcoming' : m.state === 'post' ? 'Finished' : m.status}</span><span>{m.league}</span>{m.venue && <span>{m.venue}</span>}</div>
      {m.teams.map((tm, k) => (
        <div key={k} className="ck-inn ck-live-inn">
          <span className="ck-tn"><i className="ck-crest" aria-hidden="true">{tm.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}</i>{tm.name}{!hide && tm.winner ? ' ·' : ''} {!hide && tm.winner && <em>won</em>}</span>
          <b className="ck-live-score">{m.state === 'pre' ? '' : hide ? '·' : tm.score || 'Yet to bat'}</b>
        </div>
      ))}
      <p className="ck-res ck-live-note">{m.state === 'pre' ? <>Starts {startLabel(m.start)}</> : hide ? 'Score and situation hidden (spoiler-free)' : m.note || m.status}</p>
      {!hide && m.state === 'in' && m.closeOfPlay && <p className="ck-credit">{m.closeOfPlay}</p>}
      {m.matchDays && <p className="ck-credit">{m.matchDays}</p>}
    </Focusable>
  );
}

export function CricketPage() {
  const { source, settings, profile } = useApp();
  const nav = useNavigate();
  const hide = !!settings.spoilerFree;
  const { data, error, reload } = useData(() => source.sx('open', { league: 'cricket', kind: 'cricket-recent' }), [profile?.id], 'cricket:recent');
  const lv = useData(() => source.sx('open', { league: 'cricket', kind: 'cricket-live' }).catch(() => undefined), [profile?.id], 'cricket:live');
  const liveAns = lv.data as { available: boolean; stale?: boolean; credit?: string; data?: CricketLive } | undefined;
  const liveMatches = liveAns?.available ? liveAns.data?.matches ?? [] : [];
  const anyLive = liveMatches.some((m) => m.state === 'in');
  // ESPN's live window is 20 s on the server; the page asks every 30 s while something is in play
  useEffect(() => {
    if (!anyLive) return undefined;
    const t = setInterval(() => lv.reload(), 30_000);
    return () => clearInterval(t);
  }, [anyLive, lv.reload]);
  const liveNow = liveMatches.filter((m) => m.state === 'in');
  const soon = liveMatches.filter((m) => m.state === 'pre');
  const done = liveMatches.filter((m) => m.state === 'post');
  const [type, setType] = useState('all');
  const matches: CricketMatch[] = data?.data ?? [];
  const types = useMemo(() => [...new Set(matches.map((m) => m.type).filter(Boolean))], [matches]);
  const shown = useMemo(() => matches.filter((m) => type === 'all' || m.type === type), [matches, type]);
  const days = useMemo(() => {
    const out: { date: string; list: CricketMatch[] }[] = [];
    for (const m of shown) {
      const last = out[out.length - 1];
      if (last && last.date === m.date) last.list.push(m); else out.push({ date: m.date, list: [m] });
    }
    return out;
  }, [shown]);
  useInitialFocus('CK-back', []);
  return (
    <div className={`page league-page lm sx2 cricket-page${settings.sportsV2 ? ' lm-v2' : ''}`} data-testid="cricket-page" style={{ ['--la' as string]: '#0c3b2e', ['--lb' as string]: '#e8c547' }}>
      <LiveDock />
      <header className="lm-head">
        <span className="lm-mark" aria-hidden="true">CRK</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" focusKey="CK-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports"><Icon name="back" size={16} /> All sports</Focusable>
          <div className="lm-title"><small className="lg-kicker">{settings.sportsV2 ? 'Cricket' : 'Cricket · live scores and recent matches'}</small><h1>Cricket</h1></div>
        </div>
      </header>
      <div className="lg-body ck-wrap">
        <section className="lg-block" data-testid="cricket-live">
          <h2 className="lg-h">Live and upcoming {liveMatches.length > 0 && <small>{liveNow.length} live · {soon.length} upcoming</small>}</h2>
          {lv.data === undefined && lv.loading ? <Spinner /> : !liveAns || !liveAns.available ? (
            <p className="muted" data-testid="cricket-live-unavailable">Live scores are unavailable right now. Recent results below are not affected.</p>
          ) : !liveMatches.length ? (
            <p className="muted" data-testid="cricket-live-empty">No cricket is scheduled in the live window.</p>
          ) : (
            <>
              {liveNow.length > 0 && <div className="ck-list" data-testid="cricket-live-now">{liveNow.map((m) => <LiveCard key={m.id} m={m} hide={hide} />)}</div>}
              <div className="ck-cols">
                {soon.length > 0 && <div className="ck-col"><h3 className="ck-sub">Coming up</h3><div className="ck-list" data-testid="cricket-live-soon">{soon.slice(0, 12).map((m) => <LiveCard key={m.id} m={m} hide={hide} />)}</div></div>}
                {done.length > 0 && <div className="ck-col"><h3 className="ck-sub">Just finished</h3><div className="ck-list" data-testid="cricket-live-done">{done.slice(0, 8).map((m) => <LiveCard key={m.id} m={m} hide={hide} />)}</div></div>}
              </div>
              <p className="ck-credit" data-testid="cricket-live-credit">{liveAns.credit ?? 'Scores and stats from ESPN'}. Refreshes every 30 seconds while a match is in play.{liveAns.stale ? ' Showing the last good copy.' : ''}</p>
            </>
          )}
        </section>
        {error && !data ? <ErrorNote error={error} retry={reload} /> : !data ? <Spinner /> : !data.available || !matches.length ? (
          <section className="lg-block" data-testid="cricket-empty"><h2 className="lg-h">No recent results yet</h2><p className="muted">The results source has not synced yet, or it is switched off. It refreshes once a day.</p></section>
        ) : (
          <>
            <FocusSection focusKey="CK-types" className="gp-tabs" row testId="cricket-types">
              {(['all', ...types] as const).map((t) => (
                <Focusable key={t} className={`chip${type === t ? ' on' : ''}`} selected={type === t} onEnter={() => setType(t)} testId={`cricket-type-${t}`}>{t === 'all' ? 'All formats' : t}</Focusable>
              ))}
            </FocusSection>
            {days.map((dd) => (
              <section key={dd.date} className="lg-block" data-testid="cricket-day">
                <h2 className="lg-h">{dayLabel(dd.date)} <small>{dd.list.length} {dd.list.length === 1 ? 'match' : 'matches'}</small></h2>
                <div className="ck-list">{dd.list.map((m) => <MatchCard key={m.id} m={m} hide={hide} />)}</div>
              </section>
            ))}
            <p className="ck-credit" data-testid="cricket-credit">{data.credit ?? 'Ball-by-ball cricket data from Cricsheet (ODC-By)'}. Results of finished matches, added once a day.{data.stale ? ' Showing the last good copy.' : ''}</p>
          </>
        )}
      </div>
    </div>
  );
}
export default CricketPage;

// Cricket (batch 13). ESPN's public feed has no usable cricket scoreboard, so this page is built on the one source the BFF has: Cricsheet's ball-by-ball
// files (/api/sports/open?kind=cricket-recent), reduced server-side to match summaries. That makes it a results page for recently added matches, not a live
// scoreboard: the page says so. Hidden with hide-scores (a result is a score) and absent for kids profiles (the route answers 403).
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote, Spinner } from '../components/ui';
import LiveDock from '../components/LiveDock';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import type { CricketMatch } from '../../../shared/sports-data';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';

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

export function CricketPage() {
  const { source, settings, profile } = useApp();
  const nav = useNavigate();
  const hide = !!settings.spoilerFree;
  const { data, error, reload } = useData(() => source.sx('open', { league: 'cricket', kind: 'cricket-recent' }), [profile?.id], 'cricket:recent');
  const [type, setType] = useState('all');
  const matches = data?.data ?? [];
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
    <div className="page league-page lm sx2 cricket-page" data-testid="cricket-page" style={{ ['--la' as string]: '#0c3b2e', ['--lb' as string]: '#e8c547' }}>
      <LiveDock />
      <header className="lm-head">
        <span className="lm-mark" aria-hidden="true">CRK</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" focusKey="CK-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports"><Icon name="back" size={16} /> All sports</Focusable>
          <div className="lm-title"><small className="lg-kicker">Cricket · recent matches</small><h1>Cricket</h1></div>
        </div>
      </header>
      <div className="lg-body ck-wrap">
        {error && !data ? <ErrorNote error={error} retry={reload} /> : !data ? <Spinner /> : !data.available || !matches.length ? (
          <section className="lg-block" data-testid="cricket-empty"><h2 className="lg-h">No matches yet</h2><p className="muted">The cricket source has not synced yet, or it is switched off. It refreshes once a day.</p></section>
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
            <p className="ck-credit" data-testid="cricket-credit">{data.credit ?? 'Ball-by-ball cricket data from Cricsheet (ODC-By)'}. Finished matches only, added once a day: this is not a live scoreboard.{data.stale ? ' Showing the last good copy.' : ''}</p>
          </>
        )}
      </div>
    </div>
  );
}
export default CricketPage;

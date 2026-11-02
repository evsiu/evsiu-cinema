// Shared sports pieces (round 21, reused by the league pages of round 26): team badge, game card, game detail sheet and
// the standings table. The pages themselves are pages/leaguePage.tsx (one full page per league) and pages/olympics.tsx.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Modal } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { channelForBroadcast, teamKey, type League, type SportGame, type SportSide, type Standings } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import { accent, countdownLabel } from '../../../shared/sports-live';
import '../styles/sports.css';
import '../styles/sports3.css';


export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d;
};
const readableOn = (hex?: string) => {
  const h = hex && /^[0-9a-f]{6}$/i.test(hex) ? hex : '5a6270';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return (r! * 299 + g! * 587 + b! * 114) / 1000 > 150 ? '#14161b' : '#fff';
};

/** a team's mark: its logo, else a badge in the team colour with the abbreviation; an athlete gets the country flag */
export function Badge({ s, size = 40 }: { s: SportSide; size?: number }) {
  const [bad, setBad] = useState(false);
  const img = (!bad && (s.logo || s.flag)) || undefined;
  if (img)
    return <img className={`tb${s.flag && !s.logo ? ' flag' : ''}`} src={img} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />;
  const initials = (s.short || s.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
  return (
    <span className="tb tb-fallback" aria-hidden="true" style={{ width: size, height: size, background: `#${s.color ?? '5a6270'}`, color: readableOn(s.color), fontSize: size * 0.34 }}>
      {initials}
    </span>
  );
}

const stateLabel = (g: SportGame, hide: boolean, now?: number) => (g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'post' ? (hide ? 'Final' : g.detail) : now ? countdownLabel(Date.parse(g.start), now) || g.detail : g.detail);

function SideRow({ s, hide, state, followed }: { s: SportSide; hide: boolean; state: SportGame['state']; followed: boolean }) {
  return (
    <div className={`sg-side${s.winner ? ' win' : state === 'post' && s.winner === false ? ' lose' : ''}`}>
      <Badge s={s} size={34} />
      <span className="sg-name">
        {s.name}
        {followed && <Icon name="check" size={13} className="sg-follow" />}
      </span>
      {s.record && state === 'pre' && <span className="sg-rec">{s.record}</span>}
      {state !== 'pre' && (s.sets?.length ? <span className="sg-score sets">{hide ? '·' : s.sets.join(' ')}</span> : <span className="sg-score">{hide ? '·' : s.score ?? ''}</span>)}
    </div>
  );
}

export function GameCard({ g, i, league, hide, favs, open, channels, now }: { g: SportGame; i: number; league: League; hide: boolean; favs: Set<string>; open: (g: SportGame) => void; channels?: LiveChannel[]; now?: number }) {
  const nav = useNavigate();
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels ?? []);
  const isFav = (s: SportSide) => !!favs.has(teamKey(league.id, s.teamId) ?? '-');
  // a live score that changed since the last poll pulses the card for a few seconds (never when scores are hidden)
  const sig = g.state === 'in' && g.sides ? g.sides.map((x) => x.score).join('-') : '';
  const prevSig = useRef(sig);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (prevSig.current === sig) return;
    const was = prevSig.current;
    prevSig.current = sig;
    if (!was || !sig || hide) return;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 3500);
    return () => clearTimeout(t);
  }, [sig, hide]);
  return (
    <Focusable
      as="div"
      focusKey={`SB-${i}`}
      className={`sg-card k-${g.state}${flash ? ' flash' : ''}${g.field || g.bouts ? ' wide' : ''}${g.sides ? ' has-sides' : ''}`}
      style={g.sides ? { ['--ta' as string]: accent(g.sides[0], 'rgba(255,255,255,.25)'), ['--tb' as string]: accent(g.sides[1], 'rgba(255,255,255,.25)') } : undefined}
      onEnter={() => open(g)}
      testId={`game-${g.id}`}
    >
      <div className="sg-head">
        <span className={`sg-state${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}{stateLabel(g, hide, now)}</span>
        {g.broadcast ? <span className="sg-cast">{g.broadcast}</span> : null}
      </div>
      {carrier && (
        <button type="button" tabIndex={-1} className={`sg-watch${g.state === 'in' ? ' live' : ''}`} data-testid={`watch-${g.id}`} onClick={(e) => { e.stopPropagation(); nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`); }}>
          <Icon name="play" size={13} /> {g.state === 'in' ? 'Watch live' : 'On'} · {carrier.name}
        </button>
      )}
      {g.sides ? (
        <>
          <SideRow s={g.sides[0]} hide={hide} state={g.state} followed={isFav(g.sides[0])} />
          <SideRow s={g.sides[1]} hide={hide} state={g.state} followed={isFav(g.sides[1])} />
        </>
      ) : g.field ? (
        <>
          <div className="sg-title">{g.name}</div>
          <ol className="sg-field">
            {g.field.slice(0, 5).map((f) => (
              <li key={f.pos + f.name}>
                <b>{f.pos}</b>
                <Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={20} />
                <span>{f.name}</span>
                <em>{hide && g.state !== 'pre' ? '·' : f.value ?? ''}</em>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <div className="sg-title">{g.name}</div>
          {g.venue && <div className="sg-sub">{g.venue}</div>}
          <ul className="sg-bouts">
            {(g.bouts ?? []).slice(0, 3).map((b) => (
              <li key={b.id}>
                <span>{b.sides![0].short}</span>
                <i>vs</i>
                <span>{b.sides![1].short}</span>
                <em className={b.state === 'in' ? 'live' : ''}>{b.state === 'in' ? 'Live' : b.state === 'post' ? (hide ? 'Final' : b.sides!.find((s) => s.winner)?.short ?? 'Final') : b.detail}</em>
              </li>
            ))}
          </ul>
          {(g.bouts?.length ?? 0) > 3 && <div className="sg-more">+{(g.bouts?.length ?? 0) - 3} more</div>}
        </>
      )}
      {g.headline && g.state === 'post' && !hide && <div className="sg-story">{g.headline}</div>}
    </Focusable>
  );
}

export function Detail({ g, league, hide, favs, toggle, onClose }: { g: SportGame | null; league: League; hide: boolean; favs: Set<string>; toggle: (s: SportSide) => void; onClose: () => void }) {
  return (
    <Modal open={!!g} onClose={onClose} title={g?.name} className="sg-detail" focusKey="SPORTS-DETAIL">
      {g && (
        <div data-testid="game-detail">
          <div className="sg-meta">
            <span>{stateLabel(g, hide)}</span>
            {g.venue && <span>{g.venue}</span>}
            {g.broadcast && <span>{g.broadcast}</span>}
            <span>{new Date(g.start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
          </div>
          {g.sides && (
            <div className="sg-vs">
              {g.sides.map((s) => (
                <div key={s.name} className="sg-big">
                  <Badge s={s} size={72} />
                  <b>{s.name}</b>
                  {s.record && <small>{s.record}</small>}
                  {g.state !== 'pre' && <strong>{hide ? '·' : s.sets?.length ? s.sets.join(' ') : s.score}</strong>}
                  {s.teamId && league.kind === 'match' && (
                    <Focusable className="chip" onEnter={() => toggle(s)} testId={`follow-${s.teamId}`} selected={favs.has(teamKey(league.id, s.teamId) ?? '-')}>
                      <Icon name={favs.has(teamKey(league.id, s.teamId) ?? '-') ? 'check' : 'plus'} size={15} /> {favs.has(teamKey(league.id, s.teamId) ?? '-') ? 'Following' : 'Follow'}
                    </Focusable>
                  )}
                </div>
              ))}
            </div>
          )}
          {g.headline && !hide && <p className="sg-story">{g.headline}</p>}
          {g.field && (
            <ol className="sg-field full">
              {g.field.map((f) => (
                <li key={f.pos + f.name}>
                  <b>{f.pos}</b>
                  <Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={22} />
                  <span>{f.name}</span>
                  <em>{hide && g.state !== 'pre' ? '·' : f.value ?? ''}</em>
                </li>
              ))}
            </ol>
          )}
          {g.bouts && (
            <ul className="sg-bouts full">
              {g.bouts.map((b) => (
                <li key={b.id}>
                  <small>{b.name}</small>
                  <Badge s={b.sides![0]} size={26} />
                  <span className={b.sides![0].winner ? 'win' : ''}>{b.sides![0].name}</span>
                  <i>{hide && b.state !== 'pre' ? 'vs' : b.sides![0].sets ? `${b.sides![0].sets.join(' ')} · ${b.sides![1].sets?.join(' ')}` : 'vs'}</i>
                  <span className={b.sides![1].winner ? 'win' : ''}>{b.sides![1].name}</span>
                  <Badge s={b.sides![1]} size={26} />
                  <em className={b.state === 'in' ? 'live' : ''}>{b.state === 'in' ? 'Live' : b.state === 'post' ? 'Final' : b.detail}</em>
                </li>
              ))}
            </ul>
          )}
          <FocusSection focusKey="SPORTS-DETAIL-actions" className="sheet-actions" row>
            <Focusable className="btn" onEnter={onClose} testId="game-close">
              Close
            </Focusable>
          </FocusSection>
        </div>
      )}
    </Modal>
  );
}

export function StandingsView({ data, league, favs, toggle }: { data: Standings; league: League; favs: Set<string>; toggle: (s: SportSide) => void }) {
  const nav = useNavigate();
  if (!data.groups.length) return <p className="empty">No table for this league right now.</p>;
  let n = 0;
  return (
    <div className="st-wrap" data-testid="standings">
      {data.groups.map((g) => (
        <section key={g.name} className="st-group">
          <h3 className="st-title">{g.name}</h3>
          <div className="st-grid st-head" style={{ ['--cols' as string]: data.columns.length }}>
            <span>#</span>
            <span>Team</span>
            {data.columns.map((c) => (
              <span key={c.key} title={c.title}>
                {c.label}
              </span>
            ))}
          </div>
          {g.rows.map((r) => {
            const fav = favs.has(teamKey(league.id, r.teamId) ?? '-');
            const i = n++;
            return (
              <Focusable key={r.team.name} as="div" focusKey={`ST-${i}`} className={`st-grid st-row${fav ? ' fav' : ''}${r.rank <= 1 ? ' top' : ''}`} style={{ ['--cols' as string]: data.columns.length }} onEnter={() => (league.kind === 'match' && r.teamId ? nav(`/sports/team/${encodeURIComponent(league.id)}/${encodeURIComponent(r.teamId)}`) : toggle(r.team))} testId={`st-${r.teamId}`}>
                <span className="st-rank">{r.rank}{!!r.move && <em className={`st-move ${r.move > 0 ? 'up' : 'down'}`} aria-label={`${r.move > 0 ? 'up' : 'down'} ${Math.abs(r.move)}`}>{r.move > 0 ? '▲' : '▼'}{Math.abs(r.move)}</em>}</span>
                <span className="st-team">
                  <Badge s={r.team} size={26} />
                  {r.team.name}
                  {fav && <Icon name="check" size={13} className="sg-follow" />}
                </span>
                {data.columns.map((c) => (
                  <span key={c.key} className={c.key === 'points' || c.key === 'winPercent' ? 'strong' : ''}>
                    {r.values[c.key]}
                  </span>
                ))}
              </Focusable>
            );
          })}
        </section>
      ))}
      <p className="muted st-hint">Select a team to follow it. Followed teams show first in Scores.</p>
    </div>
  );
}

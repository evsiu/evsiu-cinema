// Shared sports pieces: team badge, game card, game detail sheet and the standings table. The pages themselves are
// pages/leaguePage.tsx (one full page per league), pages/sportsLive.tsx (the hub's hero + ticker) and pages/olympics.tsx.
// Design (sports4.css): team-tinted cards with big tabular numerals; a card is a fixed-height block so grids stay even.
import '../components/subtileSports';
import { RowLink } from '../components/RowLink';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { imgUrl } from '../components/imgUrl';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { LeadBar } from '../components/LeadBar';
import { ParChip, SetBars } from '../components/sportMini';
import { Modal } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { fieldOrder } from '../../../shared/sports-spoilers';
import { channelForBroadcast, rankingKind, teamKey, type League, type SportGame, type SportSide, type StandingRow, type Standings } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import { accent, countdownLabel } from '../../../shared/sports-live';
import { barFills, barKey, defaultGroup, l10Parts, noteLegend, streakTone } from '../../../shared/sports-ui';
import { useNow } from './useNow';
import '../styles/sports.css';
import '../styles/sports3.css';
import '../styles/league.css'; // before sports4.css so the redesign always has the last word
import '../styles/sports4.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css'; // the redesign layer: tokens, glass tiers, safe zone, score card B
import { Roll } from '../components/Roll';
import { useSubtiles } from '../components/useSubtiles';
import { Later, PlayoffPicture } from '../components/b4Lazy';
import { logoUrl, teamLogoFor } from '../components/sportsLogo';
import { fadeSwap } from '../nav/pageFade';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';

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

/** the smallest letter size the page allows (14 px; the TV layouts' own label floor, see layout-floors.css) */
const letterFloor = (): number => {
  if (typeof document === 'undefined' || !document.documentElement.classList.contains('layout-tv')) return 14;
  return window.innerWidth <= 1500 ? 15 : 22;
};
/** how many letters fit a disc of `px` at the floor size (an average capital is ~0.7 em wide, and the disc keeps a margin): three in a big one, two in a middling one, one in a small one */
export const lettersThatFit = (px: number, floor: number, want: number): number => {
  const fs = Math.max(floor, px * 0.34);
  return Math.max(1, Math.min(want, 3, Math.floor((px * 0.78) / (0.7 * fs))));
};

/** a team's mark: its logo, else a disc in the team colour with its letters; an athlete gets the country flag.
 *  The disc is always exactly as big as the picture it stands in for (never a pill) and its letters are cut to what fits at the text floor. */
export function Badge({ s, size = 40, league }: { s: SportSide; size?: number; league?: string }) {
  const [bad, setBad] = useState(false);
  const [px, setPx] = useState(size);
  const ref = useRef<HTMLSpanElement>(null);
  // logos go through the BFF's /api/img/logo proxy; a team the feed gave no logo gets ESPN's pattern for its league (BUF, MIN ...), else the letters
  const url = logoUrl(imgUrl(s.logo), size * 1.5) || teamLogoFor(league, s, size * 1.5) || logoUrl(imgUrl(s.flag), size * 1.5);
  useEffect(() => setBad(false), [url]);
  const img = (!bad && url) || undefined;
  // some pages resize their badges in CSS (phone, TV): the letters are fitted to the size that is on screen
  useEffect(() => {
    const w = ref.current?.offsetWidth;
    if (w && Math.abs(w - px) > 0.5) setPx(w);
  });
  if (img)
    return <img className={`tb${imgUrl(s.flag) && !imgUrl(s.logo) ? ' flag' : ''}`} src={img} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />;
  const code = (s.short || s.name).replace(/[^A-Za-z0-9]/g, '').toUpperCase() || '?';
  const floor = letterFloor();
  const n = lettersThatFit(px, floor, code.length);
  const fs = Math.max(floor, px * (n === 1 ? 0.46 : n === 2 ? 0.4 : 0.34));
  return (
    <span ref={ref} className="tb tb-fallback" aria-hidden="true" style={{ ['--bs' as string]: size, width: size, height: size, fontSize: fs, background: `#${s.color ?? '5a6270'}`, color: readableOn(s.color) }}>
      {code.slice(0, n)}
    </span>
  );
}

/** "Starts in 25 min" ticks on the shared clock; only upcoming games subscribe */
function PreText({ g }: { g: SportGame }) {
  const now = useNow();
  return <>{countdownLabel(Date.parse(g.start), now) || g.detail}</>;
}
/** the status line of a game: the live clock, "Final", or the countdown */
export function StateText({ g, hide }: { g: SportGame; hide: boolean }) {
  if (g.state === 'in') return <>{hide ? 'Live' : g.detail}</>;
  if (g.state === 'post') return <>{hide ? 'Final' : g.detail}</>;
  return <PreText g={g} />;
}
const stateLabel = (g: SportGame, hide: boolean) => (g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'post' ? (hide ? 'Final' : g.detail) : g.detail);

function SideRow({ s, hide, state, followed }: { s: SportSide; hide: boolean; state: SportGame['state']; followed: boolean }) {
  return (
    <div className={`sg-side${hide ? '' : s.winner ? ' win' : state === 'post' && s.winner === false ? ' lose' : ''}`}>
      <Badge s={s} size={48} />
      <span className="sg-name">
        <b>{s.name}</b>
        {followed && <Icon name="check" size={13} className="sg-follow" />}
        {s.record && !(hide && state !== 'pre') && <small className="sg-rec">{s.record}</small>}
      </span>
      {state !== 'pre' && (s.sets?.length ? <span className="sg-score sets">{hide ? '·' : s.sets.join(' ')}</span> : <span className="sg-score">{hide ? '·' : <Roll value={s.score ?? ''} />}</span>)}
    </div>
  );
}

const clockParts = (iso: string) => {
  const t = fmtDate(iso, { hour: 'numeric', minute: '2-digit' }).split(' ');
  return { t: t[0] ?? '', ap: t[1] ?? '' };
};

export const GameCard = memo(function GameCard({ g, i, league, hide, favs, open, channels }: { g: SportGame; i: number; league: League; hide: boolean; favs: Set<string>; open: (g: SportGame) => void; channels?: LiveChannel[]; /** kept for old callers; countdowns now tick on the shared clock */ now?: number }) {
  const nav = useNavigate();
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels ?? []);
  const isFav = (s: SportSide) => !!favs.has(teamKey(league.id, s.teamId) ?? '-');
  const hold = useSubtiles('sportGame', { league: league.id, g, carrier: carrier ? { id: carrier.id, name: carrier.name } : undefined }, g.sides ? `${g.sides[0].name} versus ${g.sides[1].name}` : g.name);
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
  const when = g.state === 'pre' && g.sides ? clockParts(g.start) : undefined;
  return (
    <Focusable
      as="div"
      focusKey={`SB-${i}`}
      extraProps={hold}
      className={`sg-card g4 k-${g.state}${flash ? ' flash' : ''}${g.field || g.bouts ? ' wide' : ''}${g.sides ? ' has-sides' : ''}`}
      style={g.sides ? { ['--ta' as string]: accent(g.sides[0], '#5b6475'), ['--tb' as string]: accent(g.sides[1], '#5b6475') } : undefined}
      onEnter={() => open(g)}
      testId={`game-${g.id}`}
    >
      <div className="sg-head">
        <span className={`sg-state${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}<StateText g={g} hide={hide} /></span>
        {carrier ? (
          <button type="button" tabIndex={-1} className={`sg-watch${g.state === 'in' ? ' live' : ''}`} data-testid={`watch-${g.id}`} onClick={(e) => { e.stopPropagation(); nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`); }}>
            <Icon name="play" size={13} /> {g.state === 'in' ? 'Watch' : 'On'} · {carrier.name}
          </button>
        ) : airsOn(g) ? <span className="sg-cast">{airsOn(g)}</span> : null}
      </div>
      {g.sides ? (
        <div className={`sg-sides${when ? ' has-when' : ''}`}>
          <SideRow s={g.sides[0]} hide={hide} state={g.state} followed={isFav(g.sides[0])} />
          <SideRow s={g.sides[1]} hide={hide} state={g.state} followed={isFav(g.sides[1])} />
          {when && <div className="g4-when"><b>{when.t}</b><small>{when.ap}</small></div>}
          <LeadBar g={g} hide={hide} />
        </div>
      ) : g.field ? (
        <>
          <div className="sg-title">{g.name}</div>
          <ol className="sg-field">
            {fieldOrder(g.field, hide && g.state !== 'pre').slice(0, 5).map((f) => (
              <li key={f.pos + f.name}>
                <b>{hide && g.state !== 'pre' ? '·' : f.pos}</b>
                <Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={24} />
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
});

export function Detail({ g, league, hide, favs, toggle, onClose }: { g: SportGame | null; league: League; hide: boolean; favs: Set<string>; toggle: (s: SportSide) => void; onClose: () => void }) {
  return (
    <Modal open={!!g} onClose={onClose} title={g?.name} className="sg-detail" focusKey="SPORTS-DETAIL">
      {g && (
        <div data-testid="game-detail">
          <div className="sg-meta">
            <span>{stateLabel(g, hide)}</span>
            {g.venue && <span>{g.venue}</span>}
            {airsOn(g) && <span>On {airsOn(g)}</span>}
            <span>{fmtDate(g.start, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
          </div>
          {g.sides && (
            <div className="sg-vs">
              {g.sides.map((s) => (
                <div key={s.name} className="sg-big">
                  <Badge s={s} size={72} />
                  <b>{s.name}</b>
                  {s.record && !(hide && g.state !== 'pre') && <small>{s.record}</small>}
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
              {fieldOrder(g.field, hide && g.state !== 'pre').map((f) => (
                <li key={f.pos + f.name}>
                  <b>{hide && g.state !== 'pre' ? '·' : f.pos}</b>
                  <Badge s={{ name: f.name, short: f.name, flag: f.flag }} size={22} />
                  <span>{f.name}</span>
                  <em>{hide && g.state !== 'pre' ? '·' : league.sport === 'golf' ? <ParChip value={f.value} /> : f.value ?? ''}</em>
                </li>
              ))}
            </ol>
          )}
          {g.sides && g.state !== 'pre' && !hide && league.sport === 'tennis' && <SetBars away={g.sides[0]} home={g.sides[1]} />}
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
                  {!hide && b.state !== 'pre' && b.sides && league.sport === 'tennis' && <SetBars away={b.sides[0]} home={b.sides[1]} />}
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


const teamHref = (league: League, r: StandingRow) => `/sports/team/${encodeURIComponent(league.id)}/${encodeURIComponent(r.teamId ?? '')}`;

/** the NFL / NBA tables carry playoff seeds: the Playoff picture can be drawn */
export const hasPlayoffPicture = (data: Standings | undefined, league: League): boolean => (league.id === 'nfl' || league.id === 'nba') && !!data?.groups.some((g) => g.rows.some((r) => r.seed !== undefined));

/**
 * the table: sticky column heads, a relative bar under each team, qualification bands from ESPN, streak and last-ten chips.
 * `pick` (Sports v2's Stats tab): the page chooses table or playoff picture (one switch for the section), and the table is plain: no bars
 * under the names, no hint line
 */
export function StandingsView({ data, league, favs, toggle, pick }: { data: Standings; league: League; favs: Set<string>; toggle: (s: SportSide) => void; pick?: 'table' | 'picture' }) {
  const nav = useNavigate();
  const isFav = (r: StandingRow) => favs.has(teamKey(league.id, r.teamId) ?? '-');
  const def = useMemo(() => defaultGroup(data.groups, isFav), [data, favs]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sel, setSel] = useState<number | null>(null);
  const [own, setView] = useState<'table' | 'picture'>('table');
  const seeded = hasPlayoffPicture(data, league);
  const view = pick ?? own;
  const plain = pick !== undefined;
  const cur = sel !== null && sel < data.groups.length ? sel : def;
  if (!data.groups.length) return <p className="empty">No table for this league right now.</p>;
  const shown = cur < 0 ? data.groups : [data.groups[cur]!];
  const bk = barKey(data.columns);
  const hasL10 = data.groups.some((g) => g.rows.some((r) => r.l10));
  const cols = data.columns.length + (hasL10 ? 1 : 0);
  // rows are separate grids, so the columns line up only if the widths are fixed: each column is as wide as its widest figure (or its heading), no wider,
  // which leaves the team name the rest of the row
  const lens = data.columns.map((c) => Math.max((c.label ?? '').length * 0.8, ...data.groups.flatMap((g) => g.rows.map((r) => (r.values[c.key] ?? '').length))));
  const tpl = lens.map((l) => `${Math.max(2.8, l * 1.1 + 0.5).toFixed(1)}rem`).join(' ');
  const tplm = lens.map((l) => `${Math.max(2.1, l * 0.62 + 0.4).toFixed(1)}rem`).join(' ');
  let n = 0;
  return (
    <div className={`st-wrap${plain ? ' st-v2' : ''}`} data-testid="standings">
      {seeded && !plain && (
        <FocusSection focusKey="ST-view" className="st-groups" row>
          <Focusable className={`chip sm${view === 'table' ? ' on' : ''}`} selected={view === 'table'} onEnter={() => fadeSwap(() => setView('table'))} testId="st-pic-table">Table</Focusable>
          <Focusable className={`chip sm${view === 'picture' ? ' on' : ''}`} selected={view === 'picture'} onEnter={() => fadeSwap(() => setView('picture'))} testId="st-pic-picture">Playoff picture</Focusable>
        </FocusSection>
      )}
      {seeded && view === 'picture' && <Later h={24}><PlayoffPicture data={data} league={league} favs={favs} /></Later>}
      {data.groups.length > 2 && view === 'table' && (
        <FocusSection focusKey="ST-groups" className="st-groups" row>
          {[-1, ...data.groups.map((_, k) => k)].map((k) => (
            <Focusable key={k} focusKey={`ST-g${k}`} className={`chip sm${cur === k ? ' on' : ''}`} selected={cur === k} onEnter={() => setSel(k)} testId={`st-group-${k}`}>
              {k < 0 ? `All ${data.groups.length}` : data.groups[k]!.name}
            </Focusable>
          ))}
        </FocusSection>
      )}
      {(!seeded || view === 'table') && <div className={`st-cols${shown.length > 1 ? ' multi' : data.columns.length <= 4 ? ' few' : ''}`} style={{ ['--tpl' as string]: tpl, ['--tplm' as string]: tplm }}>
        {shown.map((g) => {
          const fills = bk && !plain ? barFills(g.rows, bk) : undefined;
          const legend = noteLegend(g.rows);
          return (
            <section key={g.name} className="st-group">
              <div className="st-titlebar">
                <h3 className="st-title">{g.name}</h3>
                {legend.length > 0 && (
                  <span className="st-legend" aria-label="Qualification">
                    {legend.map((l) => <span key={l.label}><i style={{ background: l.color ? `#${l.color}` : '#8a93a6' }} />{l.label}</span>)}
                  </span>
                )}
              </div>
              <div className={`st-grid st-head${hasL10 ? ' l10' : ''}`} style={{ ['--cols' as string]: cols, ['--colsm' as string]: data.columns.length }}>
                <span>#</span>
                <span>{rankingKind(league) === 'mma' ? 'Fighter' : rankingKind(league) ? 'Player' : 'Team'}</span>
                {data.columns.map((c) => <span key={c.key} title={c.title}>{c.label}</span>)}
                {hasL10 && <span className="st-l10c" title="Last ten games">L10</span>}
              </div>
              {g.rows.map((r, ri) => {
                const fav = isFav(r);
                const i = n++;
                const l10 = l10Parts(r.l10);
                return (
                  <div
                    key={r.team.name}
                    className={`st-grid st-row${hasL10 ? ' l10' : ''}${fav ? ' fav' : ''}${r.rank <= 1 ? ' top' : ''}${r.note ? ' band' : ''}`}
                    style={{ ['--cols' as string]: cols, ['--colsm' as string]: data.columns.length, ['--edge' as string]: r.note?.color ? `#${r.note.color}` : accent(r.team, 'transparent') }}
                  >
                    <span className="st-rank">{r.rank}{!!r.move && <em className={`st-move ${r.move > 0 ? 'up' : 'down'}`} aria-label={`${r.move > 0 ? 'up' : 'down'} ${Math.abs(r.move)}`}>{r.move > 0 ? '▲' : '▼'}{Math.abs(r.move)}</em>}</span>
                    <span className={`st-team${r.team.short && r.team.short.length <= 4 ? ' ab' : ''}`}>
                      <Badge s={r.team} size={32} />
                      <RowLink className="st-name" focusKey={`ST-${i}`} onOpen={() => (league.kind === 'match' && r.teamId ? nav(teamHref(league, r)) : rankingKind(league) && r.teamId ? nav(`/sports/player/${encodeURIComponent(league.id)}/${encodeURIComponent(r.teamId)}`) : toggle(r.team))} testId={`st-${r.teamId}`} label={`${r.rank}. ${r.team.name}${r.note ? `, ${r.note.label}` : ''}`}><span className="st-full">{r.team.name}</span>{r.team.short && r.team.short.length <= 4 && <span className="st-abbr" aria-hidden="true">{r.team.short}</span>}</RowLink>
                      {fav && <Icon name="check" size={14} className="sg-follow" />}
                      {fills && <i className="st-bar" style={{ transform: `scaleX(${fills[ri]!.toFixed(3)})` }} />}
                    </span>
                    {data.columns.map((c) => {
                      const v = r.values[c.key];
                      const tone = c.key === 'streak' ? streakTone(v) : '';
                      return tone ? (
                        <span key={c.key}><em className={`st-streak ${tone}`}>{v}</em></span>
                      ) : (
                        <span key={c.key} className={c.key === 'points' || c.key === 'winPercent' || c.key === 'pts' ? 'strong' : ''}>{v}</span>
                      );
                    })}
                    {hasL10 && (
                      <span className="st-l10" title={r.l10 ? `Last ten: ${r.l10}` : undefined}>
                        {l10 ? Array.from({ length: l10.n }, (_, k) => <i key={k} className={k < l10.w ? 'w' : 'l'} />) : null}
                      </span>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>}
      {!plain && <p className="muted st-hint">{rankingKind(league) ? 'Select a player to open their page.' : `Select a team to open it${league.kind === 'match' ? '' : ' or follow it'}. Bars show each team against the others in its table.`}</p>}
    </div>
  );
}

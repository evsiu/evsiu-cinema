// The Sports hub (round 21): pick a league, see its day (scores / race / fight card), its standings and headlines, with team
// badges (logo, else a coloured badge from the team colour), followed teams first, spoiler-free scores, and a detail sheet.
// Data: source.getScoreboard / getStandings / getSportsNews (ESPN through the BFF; nothing stored). Styles: styles/sports.css.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote, Modal, Spinner } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { LEAGUES, channelForBroadcast, leagueById, teamKey, type League, type SportGame, type SportSide, type Standings } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import '../styles/sports.css';

type Tab = 'scores' | 'standings' | 'news';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n: number) => {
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

const stateLabel = (g: SportGame, hide: boolean) => (g.state === 'in' ? (hide ? 'Live' : g.detail) : g.state === 'post' ? (hide ? 'Final' : g.detail) : g.detail);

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

function GameCard({ g, i, league, hide, favs, open, channels }: { g: SportGame; i: number; league: League; hide: boolean; favs: Set<string>; open: (g: SportGame) => void; channels?: LiveChannel[] }) {
  const nav = useNavigate();
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels ?? []);
  const isFav = (s: SportSide) => !!favs.has(teamKey(league.id, s.teamId) ?? '-');
  return (
    <Focusable as="div" focusKey={`SB-${i}`} className={`sg-card k-${g.state}${g.field || g.bouts ? ' wide' : ''}`} onEnter={() => open(g)} testId={`game-${g.id}`}>
      <div className="sg-head">
        <span className={`sg-state${g.state === 'in' ? ' live' : ''}`}>{g.state === 'in' && <i className="sg-dot" />}{stateLabel(g, hide)}</span>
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

function Detail({ g, league, hide, favs, toggle, onClose }: { g: SportGame | null; league: League; hide: boolean; favs: Set<string>; toggle: (s: SportSide) => void; onClose: () => void }) {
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

function StandingsView({ data, league, favs, toggle }: { data: Standings; league: League; favs: Set<string>; toggle: (s: SportSide) => void }) {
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
                <span className="st-rank">{r.rank}</span>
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

export function SportsHub({ channels }: { channels?: LiveChannel[] }) {
  const { source, settings, setSettings, profile } = useApp();
  const nav = useNavigate();
  const favs = useMemo(() => new Set(settings.favoriteTeams ?? []), [settings.favoriteTeams]);
  const favLeagues = useMemo(() => new Set([...favs].map((k) => k.split(':')[0])), [favs]);
  const leagues = useMemo(() => [...LEAGUES].sort((a, b) => Number(favLeagues.has(b.id)) - Number(favLeagues.has(a.id))), [favLeagues]);
  const [leagueId, setLeagueId] = useState(() => (leagueById(settings.lastLeague ?? '') ? settings.lastLeague! : leagues[0]!.id));
  const league = leagueById(leagueId)!;
  const [tab, setTab] = useState<Tab>('scores');
  const [offset, setOffset] = useState(0);
  const [game, setGame] = useState<SportGame | null>(null);
  const hide = settings.spoilerFree;
  const date = ymd(addDays(offset));
  const sb = useData(() => source.getScoreboard(leagueId, date), [leagueId, date, profile?.id], `sb:${leagueId}:${date}`);
  const st = useData(() => (tab === 'standings' ? source.getStandings(leagueId) : Promise.resolve(undefined)), [leagueId, tab, profile?.id], tab === 'standings' ? `st:${leagueId}` : undefined);
  const news = useData(() => (tab === 'news' ? source.getSportsNews(leagueId) : Promise.resolve(undefined)), [leagueId, tab, profile?.id], tab === 'news' ? `news:${leagueId}` : undefined);
  const live = sb.data?.games.some((g) => g.state === 'in');
  useEffect(() => {
    if (!live || tab !== 'scores') return;
    const t = setInterval(sb.reload, 30_000);
    return () => clearInterval(t);
  }, [live, tab, sb.reload]);
  const pick = (id: string) => {
    setLeagueId(id);
    setOffset(0);
    if (settings.lastLeague !== id) setSettings({ ...settings, lastLeague: id });
  };
  const toggle = (s: SportSide) => {
    const k = teamKey(leagueId, s.teamId);
    if (!k) return;
    const next = new Set(favs);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setSettings({ ...settings, favoriteTeams: [...next] });
  };
  const days = Array.from({ length: 7 }, (_, i) => i - 3);
  const games = sb.data?.games ?? [];
  const mine = games.filter((g) => g.sides?.some((s) => favs.has(teamKey(leagueId, s.teamId) ?? '-')));
  const rest = games.filter((g) => !mine.includes(g));
  let idx = 0;
  const section = (title: string, list: SportGame[], key: string) =>
    list.length ? (
      <FocusSection key={key} focusKey={`SB-${key}`} className="row sg-section" row>
        <div className="row-head">
          <h2 className="row-title">{title}</h2>
        </div>
        <div className="sg-grid">
          {list.map((g) => (
            <GameCard key={g.id} g={g} i={idx++} league={league} hide={hide} favs={favs} channels={channels} open={(g) => (g.sides && league.kind === 'match' ? nav(`/sports/game/${encodeURIComponent(leagueId)}/${encodeURIComponent(g.id)}`) : setGame(g))} />
          ))}
        </div>
      </FocusSection>
    ) : null;
  return (
    <div className="sports-hub" data-testid="sports-hub">
      <FocusSection focusKey="SPORTS-leagues" className="sg-rail" row>
        {leagues.map((l, i) => (
          <span key={l.id} className="sg-rail-item">
            {i > 0 && leagues[i - 1]!.group !== l.group && <i className="sg-sep" aria-hidden="true" />}
            <Focusable className="rail-chip" onEnter={() => pick(l.id)} testId={`league-${l.id}`} selected={l.id === leagueId}>
              {l.short}
            </Focusable>
          </span>
        ))}
      </FocusSection>
      <div className="sg-bar">
        <FocusSection focusKey="SPORTS-tabs" className="sg-seg" row>
          {(['scores', ...(league.standings ? ['standings'] : []), 'news'] as Tab[]).map((t) => (
            <Focusable key={t} className={`seg${t === tab ? ' on' : ''}`} onEnter={() => setTab(t)} testId={`sports-tab-${t}`} selected={t === tab}>
              {t === 'scores' ? (league.kind === 'field' ? 'Results' : 'Scores') : t === 'standings' ? 'Standings' : 'Headlines'}
            </Focusable>
          ))}
        </FocusSection>
        {tab === 'scores' && (
          <FocusSection focusKey="SPORTS-days" className="sg-days" row>
            {days.map((d) => {
              const dt = addDays(d);
              return (
                <Focusable key={d} className={`sg-day${d === offset ? ' on' : ''}`} onEnter={() => setOffset(d)} testId={`day-${d}`} selected={d === offset}>
                  <small>{d === 0 ? 'Today' : dt.toLocaleDateString('en-US', { weekday: 'short' })}</small>
                  <b>{dt.getDate()}</b>
                </Focusable>
              );
            })}
          </FocusSection>
        )}
      </div>
      {tab === 'scores' && (
        <>
          {sb.error && !sb.data ? (
            <ErrorNote error={sb.error} retry={sb.reload} />
          ) : !sb.data ? (
            <Spinner />
          ) : !games.length ? (
            <p className="empty" data-testid="sports-empty">
              No {league.short} {league.kind === 'field' ? 'events' : 'games'} on {offset === 0 ? 'today' : new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}. Try another day.
            </p>
          ) : (
            <>
              {section('Your teams', mine, 'mine')}
              {section('Live now', rest.filter((g) => g.state === 'in'), 'live')}
              {section(league.kind === 'match' ? 'Upcoming' : 'Coming up', rest.filter((g) => g.state === 'pre'), 'pre')}
              {section(league.kind === 'match' ? 'Final' : 'Results', rest.filter((g) => g.state === 'post'), 'post')}
            </>
          )}
        </>
      )}
      {tab === 'standings' && (st.error && !st.data ? <ErrorNote error={st.error} retry={st.reload} /> : st.data ? <StandingsView data={st.data} league={league} favs={favs} toggle={toggle} /> : <Spinner />)}
      {tab === 'news' &&
        (news.error && !news.data ? (
          <ErrorNote error={news.error} retry={news.reload} />
        ) : !news.data ? (
          <Spinner />
        ) : !news.data.length ? (
          <p className="empty">No headlines right now.</p>
        ) : (
          <FocusSection focusKey="SPORTS-news" className="sn-list" data-testid="sports-news">
            {news.data.map((n, i) => (
              <Focusable key={n.id} as="div" focusKey={`NEWS-${i}`} className="sn-card" onEnter={() => n.url && window.open(n.url, '_blank', 'noopener,noreferrer')} testId={`news-${i}`}>
                {n.image ? <img src={n.image} alt="" loading="lazy" decoding="async" /> : <span className="sn-ph" />}
                <div>
                  <b>{n.headline}</b>
                  {n.summary && <p>{n.summary}</p>}
                  <small>{[n.byline, n.published && new Date(n.published).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })].filter(Boolean).join(' · ')}</small>
                </div>
              </Focusable>
            ))}
          </FocusSection>
        ))}
      <Detail g={game} league={league} hide={hide} favs={favs} toggle={toggle} onClose={() => setGame(null)} />
    </div>
  );
}

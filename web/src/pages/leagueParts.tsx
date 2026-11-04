// The pieces of a league page (pages/leaguePage.tsx): featured scoreboard, day strip, standings panel, leader cutouts, headlines,
// channel chips. All of them take plain data and callbacks; none of them fetch. Styles: styles/sports4.css.
import { NewsPic } from '../components/NewsPic';
import { imgUrl } from '../components/imgUrl';
import { memo, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { usePortrait } from '../components/portrait';
import { ChannelLogo, logoMetaOf } from '../components/ChannelLogo';
import { SlideRow } from '../components/SlideRow';
import { proc } from '../art/procedural';
import { Focusable, FocusSection } from '../nav/spatial';
import { channelForBroadcast, type League, type LeaderBoard, type SportGame, type SportNewsItem, type Standings } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import { accent } from '../../../shared/sports-live';
import { barFills, barKey } from '../../../shared/sports-ui';
import { playerPath } from './PlayerPage';
import { addDays, Badge, StateText } from './sportsHub';

const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

export function Face({ src: raw, name, size = 56 }: { src?: string; name: string; size?: number }) {
  const [bad, setBad] = useState(false);
  const src = usePortrait(raw, size, size <= 64 ? 'crest' : 'cutout');
  return !src || bad ? (
    <span className="lg-face ph" style={{ ['--bs' as string]: size, width: size, height: size }} aria-hidden="true">{initials(name)}</span>
  ) : (
    <img className="lg-face" src={src} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />
  );
}

/** the day strip: three days back to three ahead, today marked */
export function DayStrip({ offset, setOffset }: { offset: number; setOffset: (d: number) => void }) {
  return (
    <FocusSection focusKey="SPORTS-days" className="sg-days s4-days" row>
      {[-3, -2, -1, 0, 1, 2, 3].map((d) => {
        const dt = addDays(d);
        return (
          <Focusable key={d} className={`sg-day${d === offset ? ' on' : ''}${d === 0 ? ' today' : ''}`} onEnter={() => setOffset(d)} testId={`day-${d}`} selected={d === offset} label={dt.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}>
            <small>{d === 0 ? 'Today' : dt.toLocaleDateString('en-US', { weekday: 'short' })}</small>
            <b>{dt.getDate()}</b>
          </Focusable>
        );
      })}
    </FocusSection>
  );
}

/** the one game the overview leads with: a followed team's live game, else the closest, else the next to start */
export function FeaturedGame({ league, g, hide, channels }: { league: League; g: SportGame; hide: boolean; channels: LiveChannel[] }) {
  const nav = useNavigate();
  if (!g.sides) return null;
  const carrier = g.state === 'post' ? undefined : channelForBroadcast(g.broadcast, channels);
  const open = () => nav(`/sports/game/${encodeURIComponent(league.id)}/${encodeURIComponent(g.id)}`);
  return (
    <section className={`s4-feat k-${g.state}`} style={{ ['--ta' as string]: accent(g.sides[0], '#5b6475'), ['--tb' as string]: accent(g.sides[1], '#5b6475') }}>
      <div className="s4-feat-top">
        <span className="s4-kick">{g.state === 'in' ? 'Live now' : g.state === 'pre' ? 'Up next' : 'Final'}</span>
        {g.note && <span className="s4-feat-note">{g.note}</span>}
      </div>
      <FocusSection focusKey="LG-feature-sec" className="s4-feat-body" row>
        <Focusable as="div" focusKey="LG-feature" className="s4-feat-board" onEnter={open} testId="league-feature" label={`${g.sides[0].name} versus ${g.sides[1].name}`}>
          <div className="s4-feat-sides">
            {g.sides.map((s) => (
              <div key={s.name} className={`s4-feat-side${s.winner ? ' win' : g.state === 'post' && s.winner === false ? ' lose' : ''}`}>
                <Badge s={s} size={84} />
                <span className="s4-feat-name"><b>{s.name}</b>{s.record && <small>{s.record}</small>}</span>
                {g.state !== 'pre' && <strong className="s4-feat-score">{hide ? '·' : s.score ?? ''}</strong>}
              </div>
            ))}
          </div>
          <div className="s4-feat-info">
            <span className={`sx-chip ${g.state === 'in' ? 'live' : 'soon'}`}>{g.state === 'in' && <i className="sg-dot" />}<StateText g={g} hide={hide} /></span>
            {hide && g.state !== 'pre' && <small className="s4-feat-hidden"><Icon name="eye" size={14} /> Scores hidden</small>}
            <small>{[g.venue, g.broadcast].filter(Boolean).join(' · ')}</small>
          </div>
        </Focusable>
        {carrier && (
          <Focusable className="btn btn-primary s4-feat-watch" onEnter={() => nav(`/play/${encodeURIComponent(carrier.id)}?channel=1`)} testId="league-feature-watch" label={`Watch on ${carrier.name}`}>
            <Icon name="play" size={18} /> {g.state === 'in' ? 'Watch live' : 'Watch'}
            <small>{carrier.name}</small>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}

/** a compact table: rank, team, one stat and a bar showing it against the rest of the group */
export function MiniTable({ data, league, limit = 8 }: { data: Standings; league: League; limit?: number }) {
  const nav = useNavigate();
  const g = data.groups[0];
  if (!g) return null;
  const key = barKey(data.columns);
  const col = data.columns.find((c) => c.key === key) ?? data.columns[0];
  const rows = g.rows.slice(0, limit);
  const fills = key ? barFills(rows, key) : undefined;
  return (
    <div className="lg-mini" data-testid="mini-table">
      <div className="lg-mini-head"><b>{g.name}</b><span>{col?.label}</span></div>
      {rows.map((r, i) => (
        <Focusable key={r.team.name} as="div" focusKey={`LG-MT-${i}`} className="lg-mini-row" onEnter={() => (league.kind === 'match' && r.teamId ? nav(`/sports/team/${encodeURIComponent(league.id)}/${encodeURIComponent(r.teamId)}`) : undefined)} style={{ ['--edge' as string]: r.note?.color ? `#${r.note.color}` : 'transparent' }}>
          <i>{r.rank}{!!r.move && <b className={`lg-mini-mv ${r.move > 0 ? 'up' : 'down'}`} aria-label={`${r.move > 0 ? 'up' : 'down'} ${Math.abs(r.move)}`}>{r.move > 0 ? '▲' : '▼'}</b>}</i>
          <Badge s={r.team} size={30} />
          <span>{r.team.name}</span>
          <em>{col ? r.values[col.key] : ''}</em>
          {fills && <u className="lg-mini-bar" style={{ transform: `scaleX(${fills[i]!.toFixed(3)})` }} />}
        </Focusable>
      ))}
    </div>
  );
}

/** channels that carry the league: one slim row of logo chips, a red dot where something is on now */
export function ChannelChips({ league, items, onAir }: { league: League; items: { c: LiveChannel; why: string }[]; onAir: (c: LiveChannel) => { title: string } | undefined }) {
  const nav = useNavigate();
  return (
    <section className="lg-block" data-testid="league-watch">
      <h2 className="lg-h">{league.short} channels <small>{items.length} on your lineup</small></h2>
      <SlideRow>
        <FocusSection focusKey="LG-channels" className="row-track s4-rail s4-chans" row testId="league-channels">
          {items.slice(0, 20).map(({ c, why }, i) => {
            const p = onAir(c);
            return (
              <Focusable key={c.id} as="div" focusKey={`LG-CH-${i}`} className={`s4-chan${p ? ' on' : ''}`} onEnter={() => nav(`/play/${encodeURIComponent(c.id)}?channel=1`)} testId={`lg-ch-${c.id}`} label={`${c.name}${p ? `, ${p.title}` : ''}`}>
                <span className="s4-chan-art"><ChannelLogo image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} seed={c.id} meta={logoMetaOf(c)} /></span>
                <span className="s4-chan-meta">
                  <b>{c.number} · {c.name}</b>
                  <small>{p ? p.title : why === 'league' ? 'League channel' : 'Nothing on now'}</small>
                </span>
                {p && <i className="s4-chan-live" aria-hidden="true" />}
              </Focusable>
            );
          })}
        </FocusSection>
      </SlideRow>
    </section>
  );
}

/** season leaders, full size: one category at a time. #1 stands out as a cutout over a team-tinted panel, 2nd to 10th list beside it */
export const LeaderBoardPanel = memo(function LeaderBoardPanel({ b, lid, prefix }: { b: LeaderBoard; lid: string; prefix: string }) {
  const nav = useNavigate();
  const [top, ...rest] = b.rows;
  if (!top) return null;
  const open = (id?: string) => (id ? nav(playerPath(lid, id)) : undefined);
  return (
    <div className="lg-leader s4-ld" data-testid={`leader-${b.key}`}>
      <Focusable as="div" focusKey={`${prefix}-top`} className="s4-ld-top" onEnter={() => open(top.athleteId)} testId={`leader-top-${b.key}`} label={`${top.name}, ${top.value} ${b.label}. Player page`}>
        <div className="s4-ld-cut"><Face src={top.headshot} name={top.name} size={200} /></div>
        <div className="s4-ld-who">
          <small>#1 · {b.label}</small>
          <b>{top.name}</b>
          <span>{imgUrl(top.teamLogo) ? <img src={imgUrl(top.teamLogo)} alt="" width={28} height={28} loading="lazy" /> : null}{top.team ?? ''}</span>
          <strong className="s4-ld-val">{top.value}</strong>
        </div>
      </Focusable>
      <ol className="lg-leader-rest s4-ld-rest">
        {rest.slice(0, 9).map((r) => (
          <Focusable key={r.rank} as="li" focusKey={`${prefix}-${r.rank}`} onEnter={() => open(r.athleteId)} testId={`leader-row-${b.key}-${r.rank}`} label={`${r.name} player page`}>
            <i>{r.rank}</i>
            <Face src={r.headshot} name={r.name} size={44} />
            <span>{r.name}{r.team ? <small>{r.team}</small> : null}</span>
            <em>{r.value}</em>
          </Focusable>
        ))}
      </ol>
    </div>
  );
});

/** overview teaser: the category's #1 as a cutout card; opens that category on the Leaders tab */
export function LeaderTeaser({ b, k, onOpen }: { b: LeaderBoard; k: string; onOpen: () => void }) {
  const top = b.rows[0];
  if (!top) return null;
  return (
    <Focusable as="div" focusKey={k} className="s4-lt" onEnter={onOpen} testId={`leader-${b.key}`} label={`${b.label} leader ${top.name}, ${top.value}`}>
      <div className="s4-lt-cut"><Face src={top.headshot} name={top.name} size={132} /></div>
      <div className="s4-lt-txt">
        <small>{b.label}</small>
        <b>{top.name}</b>
        <span>{top.team ?? ''}</span>
        <strong>{top.value}</strong>
      </div>
    </Focusable>
  );
}

/** headlines: a lead story with its picture, then the rest. `brief` is the overview version (lead + three), `full` the News tab */
export function NewsBlock({ items, prefix, variant }: { items: SportNewsItem[]; prefix: string; variant: 'brief' | 'full' }) {
  const list = items.slice(0, variant === 'brief' ? 4 : 13);
  const [lead, ...rest] = list;
  if (!lead) return null;
  const go = (n: SportNewsItem) => n.url && window.open(n.url, '_blank', 'noopener,noreferrer');
  const when = (n: SportNewsItem) => [n.byline, n.published && new Date(n.published).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })].filter(Boolean).join(' · ');
  return (
    <FocusSection focusKey={`LG-${prefix}`} className={`s4-news ${variant}`} testId="sports-news">
      <Focusable as="div" focusKey={`${prefix}-0`} className="s4-news-lead" onEnter={() => go(lead)} testId="news-0" label={lead.headline}>
        <span className="s4-pic">{imgUrl(lead.image) ? <img src={imgUrl(lead.image)} alt="" loading="lazy" decoding="async" /> : null}</span>
        <span className="s4-news-txt">
          <b>{lead.headline}</b>
          {lead.summary && <p>{lead.summary}</p>}
          <small>{when(lead)}</small>
        </span>
      </Focusable>
      <div className="s4-news-rest">
        {rest.map((n, i) => (
          <Focusable key={n.id} as="div" focusKey={`${prefix}-${i + 1}`} className="s4-news-card" onEnter={() => go(n)} testId={`news-${i + 1}`} label={n.headline}>
            <span className="s4-pic"><NewsPic src={n.image} decoding="async" /></span>
            <span className="s4-news-txt"><b>{n.headline}</b><small>{when(n)}</small></span>
          </Focusable>
        ))}
      </div>
    </FocusSection>
  );
}

/** true once the element scrolls near the screen (lazy blocks below the fold: no request until then) */
export function useNearScreen(ref: { current: Element | null }): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ref]);
  return near;
}

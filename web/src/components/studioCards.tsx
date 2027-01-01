// Sports Studio pieces (design canvas "evsiu Media: Sports Studio and refinements", boards 60 to 68): the pop-out cutout, the live hero card with the
// jersey watermark, and the team-colour wash. Everything is CSS + plain elements (transform / opacity only, no filters on TV), styled in sports-studio.css.
// The faceless silhouette cutout is gone (people art lives in components/sportsArt.tsx): the card is the team-colour wash, the abbreviation watermark and the score.
import { threeDigits } from '../../../shared/sports-ui';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { airsOn } from '../../../shared/networks';
import { leagueById, type SportGame, type SportSide } from '../../../shared/sports';
import { leagueMark, type AroundGame } from '../../../shared/sports-live';
import { heroColors } from './athlete';
import { StateText } from '../pages/sportsHub';

export const sideCode = (s: Pick<SportSide, 'short' | 'name'>) => (s.short || s.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();

const gameHref = (a: AroundGame) => `/sports/game/${encodeURIComponent(a.league)}/${encodeURIComponent(a.game.id)}`;

/** share of the points so far, 0..1 (a momentum bar from real scores; 0.5 before anybody scores) */
export function scoreShare(a: string | undefined, b: string | undefined): number {
  const x = Number(a), y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x + y <= 0) return 0.5;
  return Math.max(0.08, Math.min(0.92, x / (x + y)));
}

/** the inside of a Studio game card (wash, watermark, two cutouts, badge + clock, score, momentum, last play). The caller supplies the focusable frame. */
export function BoardInner({ g, league, hide, mine }: { g: SportGame; league: string; hide: boolean; mine?: boolean }) {
  if (!g.sides) return null;
  const [s0, s1] = g.sides;
  const lg = leagueById(league);
  const share = scoreShare(s0.score, s1.score);
  const live = g.state === 'in';
  return (
    <>
      <span className="st-bgp" aria-hidden="true">
        <i className="st-w1" /><i className="st-w2" />
        <i className="st-wmk l" data-c={sideCode(s0)} aria-hidden="true" /><i className="st-wmk r" data-c={sideCode(s1)} aria-hidden="true" />
      </span>
      <div className="st-hd">
        <span className={`st-bdg${live ? ' hot' : ''}`}>{live && <i className="b3-livedot" />}{live ? 'LIVE' : g.state === 'post' ? 'FINAL' : 'UP NEXT'} · {lg ? leagueMark(lg.short) : league}{mine ? ' ★' : ''}</span>
        <span className="st-clk"><StateText g={g} hide={hide} /></span>
      </div>
      <div className={`st-sc${!hide && g.state !== 'pre' && threeDigits(s0.score, s1.score) ? ' wide' : ''}`}>
        <b>{hide || g.state === 'pre' ? '·' : s0.score}</b>
        <small>{s0.short || s0.name} · {s1.short || s1.name}</small>
        <b>{hide || g.state === 'pre' ? '·' : s1.score}</b>
      </div>
      <div className="st-ft">
        {!hide && g.state !== 'pre' && <span className="st-mom" role="img" aria-label="Share of the points so far"><i style={{ width: `${Math.round(share * 100)}%` }} /></span>}
        <span className="st-pbp">{[airsOn(g) && `On ${airsOn(g)}`, hide ? g.venue : g.headline ?? g.venue].filter(Boolean).map((t) => <span key={t}>{t}</span>)}</span>
      </div>
    </>
  );
}

export const studioVars = (g: SportGame): React.CSSProperties => ({ ['--c1' as string]: heroColors(g.sides?.[0].color).a, ['--c2' as string]: heroColors(g.sides?.[1].color).a });

/** the live hero card of the Home tab */
export function StudioLiveCard({ a, i, hide, mine }: { a: AroundGame; i: number; hide: boolean; mine: boolean }) {
  const nav = useNavigate();
  const g = a.game;
  if (!g.sides) return null;
  return (
    <Focusable as="div" focusKey={`HB-${i}`} className={`st-card k-${g.state}${mine ? ' mine' : ''}`} style={studioVars(g)} onEnter={() => nav(gameHref(a))} testId={`band-${g.id}`} label={`${g.sides[0].name} versus ${g.sides[1].name}`}>
      <BoardInner g={g} league={a.league} hide={hide} mine={mine} />
    </Focusable>
  );
}

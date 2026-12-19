// People and logos on the sports pages (replaces the faceless silhouettes):
//   LeagueLogo  - a league's real logo on a plain dark glass tile; a clean wordmark when the logo is missing
//   Badge logos - proxied through /api/img/logo (sportsHub.tsx Badge calls logoUrl / teamLogoFor)
//   GameHeroArt - a team game's hero: abbreviation watermark + ONE featured player under each team (QB, leading scorer, starting pitcher ...)
//   PlayerOfGame- the best stat line once the game is final
//   TeamFace    - a team page's featured player (QB ...) in the hero
//   LeadersStrip- field sports (F1, golf, cycling ...): the top 3 to 5 with photos
// A missing photo is a neutral team-coloured badge with initials, never a body figure. Kids profiles get no photos at all (usePortrait), only crests and initials.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { leagueLogoRef, logoPath, wordmark, type LogoRef } from '../../../shared/sports-art';
import { featuredFor, playerOfGame, teamFace, type Featured } from '../../../shared/sports-people';
import { leagueById, type FieldEntry, type GameDetail, type SportSide, type RosterPlayer } from '../../../shared/sports';
import { artMode } from './artMode';
import { snap } from './sportsLogo';
import { mockLogo } from './sportsArtMock';
import { heroColors, initials } from './athlete';
import { badgeRgb } from './teamColours';
export { badgeRgb };
import { usePortrait } from './portrait';
import { isDarkMark } from './logoLift';
import '../styles/sports-people.css';

export { logoUrl, teamLogoFor } from './sportsLogo';

const leagueSrc = (id: string, px: number, short?: string): string | undefined => {
  const ref: LogoRef | undefined = leagueLogoRef(id);
  const lg = leagueById(id);
  if (artMode.mock) return mockLogo(wordmark(short ?? lg?.short ?? id));
  return ref ? logoPath(ref, snap(px)) : undefined;
};

/** logos read once per URL: true = a dark mark that would vanish on the dark tile, drawn white instead (ESPN's own dark-page look) */
const darkMarks = new Map<string, boolean>();
function readDarkMark(img: HTMLImageElement): boolean {
  const key = img.currentSrc || img.src;
  const known = darkMarks.get(key);
  if (known !== undefined) return known;
  let dark = false;
  try {
    const w = 48, h = Math.max(1, Math.round((48 * img.naturalHeight) / Math.max(1, img.naturalWidth)));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (g) {
      g.drawImage(img, 0, 0, w, h);
      dark = isDarkMark(g.getImageData(0, 0, w, h).data);
    }
  } catch { /* a picture the canvas may not read: drawn as it is */ }
  darkMarks.set(key, dark);
  return dark;
}

/** a league's tile: its logo on plain dark glass (a dark mark drawn white); the wordmark (letters, no gradient) if there is no logo or it fails to load */
export function LeagueLogo({ league, size = 56, className = '', short }: { league: string; size?: number; className?: string; short?: string }) {
  const lg = leagueById(league);
  const src = leagueSrc(league, size, short);
  const [bad, setBad] = useState(false);
  const [dark, setDark] = useState(() => (src ? darkMarks.get(new URL(src, location.href).href) ?? false : false));
  useEffect(() => setBad(false), [src]);
  const label = lg?.name ?? league;
  return (
    <span className={`pe-lt ${className}`} style={{ ['--pe-s' as string]: `${size}px` }} role="img" aria-label={label} data-testid="league-logo" data-has-logo={src && !bad ? '1' : '0'}>
      {src && !bad ? <img className={dark ? 'pe-dark' : undefined} src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onLoad={(e) => setDark(readDarkMark(e.currentTarget))} onError={() => setBad(true)} /> : <b>{wordmark(short ?? lg?.short ?? league)}</b>}
    </span>
  );
}

/** neutral badge for a player without a photo: initials on the team colour (a circle, never a body) */
export function InitialsBadge({ name, color, size = 120, className = '' }: { name: string; color?: string; size?: number; className?: string }) {
  return <span className={`pe-ini ${className}`} role="img" aria-label={name} style={{ width: size, height: size, fontSize: size * 0.36, ['--ar' as string]: badgeRgb(color) }}><b>{initials(name)}</b></span>;
}
/** one featured player: cutout photo (or initials) with name, role and the stat line */
export function FeaturedFigure({ f, color, h = 220, showLine = true, side, onOpen, league }: { f: Featured; color?: string; h?: number; showLine?: boolean; side?: 'l' | 'r'; onOpen?: () => void; league?: string }) {
  const src = usePortrait(f.headshot, h * 0.8, 'cutout');
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  const nav = useNavigate();
  const go = onOpen ?? (f.athleteId && league ? () => nav(`/sports/player/${encodeURIComponent(league)}/${encodeURIComponent(f.athleteId!)}`) : undefined);
  const c = heroColors(color);
  const body = (
    <>
      <span className="pe-fig-pic" style={{ height: h }}>
        {src && !bad ? <img src={src} alt={f.name} height={h} loading="lazy" decoding="async" onError={() => setBad(true)} /> : <InitialsBadge name={f.name} color={color} size={Math.round(h * 0.56)} />}
      </span>
      <span className="pe-fig-cap"><b>{f.name}</b><small>{f.role}{showLine && f.line ? ` · ${f.line}` : ''}</small></span>
    </>
  );
  const cls = `pe-fig${side ? ` ${side}` : ''}`;
  const style = { ['--ar' as string]: badgeRgb(color), ['--a' as string]: c.a } as React.CSSProperties;
  return go
    ? <Focusable as="div" className={cls} style={style} onEnter={go} testId="featured-player" label={`${f.name}, ${f.role}`}>{body}</Focusable>
    : <div className={cls} style={style} data-testid="featured-player">{body}</div>;
}

/** the hero art of a team game: abbreviation watermarks behind the scoreboard and one featured player under each team. Spoiler-free: once a game has started
 *  its stat lines are results, so with scores hidden only the player's name and role show (and nothing at all if the leaders are results of a started game). */
export function GameHeroArt({ d, away, home, sport, hide }: { d: GameDetail; away: SportSide; home: SportSide; sport: string; hide: boolean }) {
  const started = d.game.state !== 'pre';
  const fa = hide && started ? undefined : featuredFor(sport, d, 'away');
  const fh = hide && started ? undefined : featuredFor(sport, d, 'home');
  return (
    <>
      <span className="pe-wm l" aria-hidden="true">{abbr(away)}</span>
      <span className="pe-wm r" aria-hidden="true">{abbr(home)}</span>
      {(fa || fh) && (
        <div className="pe-faces" data-testid="hero-faces">
          {fa ? <FeaturedFigure f={fa} color={away.color} side="l" league={d.league} showLine={!hide} /> : <span />}
          {fh ? <FeaturedFigure f={fh} color={home.color} side="r" league={d.league} showLine={!hide} /> : <span />}
        </div>
      )}
    </>
  );
}
const abbr = (s: Pick<SportSide, 'short' | 'name'>) => (s.short || s.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase();

/** Player of the game (final only, scores shown) */
export function PlayerOfGameCard({ d, sport, away, home, hide }: { d: GameDetail; sport: string; away: SportSide; home: SportSide; hide: boolean }) {
  if (hide || d.game.state !== 'post') return null;
  const p = playerOfGame(sport, d, d.game);
  if (!p) return null;
  const team = p.side === 'away' ? away : home;
  return (
    <section className="pe-pog" data-testid="player-of-game" aria-label="Player of the game">
      <h3 className="pe-pog-h">Player of the game</h3>
      <FeaturedFigure f={{ ...p, role: `${team.short || team.name}${p.pos ? ` · ${p.pos}` : ''}` }} color={team.color} h={200} league={d.league} />
    </section>
  );
}

/** a team page's face: the featured roster player (QB, starting pitcher ...), absolutely placed where the silhouette used to stand */
export function TeamFace({ roster, sport, color, league, className = '' }: { roster?: RosterPlayer[]; sport: string; color?: string; league: string; className?: string }) {
  const pick = teamFace(sport, roster);
  const src = usePortrait(pick?.player.headshot, 320, 'cutout');
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (!pick || !src || bad) return null; // no photo: the logo wash alone is the hero (no placeholder figure)
  return (
    <span className={`pe-team-face ${className}`} data-testid="team-face" title={`${pick.player.name} · ${pick.role}`} data-league={league} style={{ ['--tc' as string]: heroColors(color).a }}>
      <img src={src} alt={`${pick.player.name}, ${pick.role}`} loading="lazy" decoding="async" onError={() => setBad(true)} />
    </span>
  );
}

/** field sports: the top 3 to 5 of a leaderboard with photos instead of a head-to-head */
export function LeadersStrip({ field, golf, n = 5, children }: { field: FieldEntry[]; golf?: boolean; n?: number; children?: (f: FieldEntry) => React.ReactNode }) {
  const top = field.slice(0, Math.min(5, Math.max(3, n)));
  if (top.length < 3) return null;
  return (
    <div className="pe-strip" data-testid="leaders-strip">
      {top.map((f) => (
        <div key={f.pos + f.name} className="pe-strip-i">
          <b className="pe-strip-pos">{f.pos}</b>
          <FeaturedFigure f={{ name: f.name, headshot: f.headshot, role: golf ? 'To par' : 'Gap', line: f.value, side: 'away' }} h={150} />
          {children?.(f)}
        </div>
      ))}
    </div>
  );
}

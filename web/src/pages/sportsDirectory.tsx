// Sports → Leagues (round 26): every league as a themed tile, grouped by sport; your followed teams' leagues come first.
// A tile opens that league's own page (pages/leaguePage.tsx); Olympics has its own (pages/olympics.tsx).
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { SlideRow } from '../components/SlideRow';
import { LEAGUES, leagueTheme, type League, type SportGroup } from '../../../shared/sports';
import { leagueMark } from '../../../shared/sports-live';
import type { AroundGame } from '../../../shared/sports-live';
import { liveByLeague } from './sportsLive';
import '../styles/league.css';
import '../styles/sports3.css';
import '../styles/sports4.css';
import { usePageStateOf } from '../nav/restore';

const ORDER: SportGroup[] = ['Football', 'Basketball', 'Baseball', 'Hockey', 'Soccer', 'College', 'Racing', 'Combat', 'Golf & Tennis'];

/** `around` is today's games across the big leagues (the hub fetches it once for the stage, the hero and this page) */
export function LeagueDirectory({ around }: { around: AroundGame[] | undefined }) {
  const { settings } = useApp();
  const nav = useNavigate();
  const [only, setOnly] = usePageStateOf<SportGroup | 'all'>('only', 'all', true);
  const favLeagues = useMemo(() => new Set((settings.favoriteTeams ?? []).map((k) => k.split(':')[0])), [settings.favoriteTeams]);
  const mine = LEAGUES.filter((l) => favLeagues.has(l.id));
  const live = useMemo(() => liveByLeague(around), [around]);
  const onNow = LEAGUES.filter((l) => live[l.id]);
  // one quick row: leagues with a game on right now, then the leagues of the teams you follow
  const quick = [...onNow.map((l) => ['live-', l] as const), ...mine.filter((l) => !live[l.id]).map((l) => ['mine-', l] as const)];
  let n = 0;
  const tile = (l: League | { id: string; short: string; name: string }, path: string, pre = '') => {
    const t = leagueTheme(l.id);
    return (
      <Focusable key={pre + l.id} as="div" focusKey={`LD-${n++}`} className={`ld-tile${live[l.id] ? ' is-live' : ''}`} extraProps={{ "data-mark": leagueMark(l.short) }} style={{ ['--la' as string]: t.a, ['--lb' as string]: t.b }} onEnter={() => nav(path)} testId={`${pre || 'league-'}${l.id}`} label={l.name}>
        {live[l.id] ? <i className="ld-live"><i className="sg-dot" />{live[l.id]} LIVE</i> : null}
        <b className="ld-short">{l.short}</b>
        <span className="ld-name">{l.name}</span>
        {favLeagues.has(l.id) && <i className="ld-fav">Following</i>}
      </Focusable>
    );
  };
  return (
    <div className="ld" data-testid="sports-leagues">
      <FocusSection focusKey="LD-chips" className="ld-chips" row testId="ld-chips">
        {(['all', ...ORDER] as const).map((g) => (
          <Focusable key={g} focusKey={`LD-chip-${g}`} className={`chip${only === g ? ' on' : ''}`} selected={only === g} onEnter={() => setOnly(g)} testId={`ld-chip-${g}`}>
            {g === 'all' ? 'All sports' : g}
            {g !== 'all' && LEAGUES.some((l) => l.group === g && live[l.id]) && <i className="ld-chip-dot" />}
          </Focusable>
        ))}
      </FocusSection>
      {only === 'all' && quick.length > 0 && (
        <FocusSection focusKey="LD-live" className="ld-group ld-quick" row>
          <h2 className="lg-h">Live &amp; yours <small>{onNow.length > 0 ? `${onNow.length} with a game on` : 'your teams’ leagues'}</small></h2>
          <SlideRow><div className="ld-grid">{quick.map(([pre, l]) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`, pre))}</div></SlideRow>
        </FocusSection>
      )}
      {ORDER.filter((g) => only === 'all' || only === g).map((g) => {
        const list = LEAGUES.filter((l) => l.group === g);
        if (!list.length) return null;
        return (
          <FocusSection key={g} focusKey={`LD-${g}`} className="ld-group" row>
            <h2 className="lg-h">{g}</h2>
            <SlideRow><div className="ld-grid">{list.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`))}</div></SlideRow>
          </FocusSection>
        );
      })}
      {(only === 'all') && <FocusSection focusKey="LD-games" className="ld-group" row>
        <h2 className="lg-h">The Games</h2>
        <SlideRow><div className="ld-grid">{tile({ id: 'olympics', short: 'Olympics', name: 'Summer & Winter Olympic Games' }, '/sports/olympics')}</div></SlideRow>
      </FocusSection>}
    </div>
  );
}

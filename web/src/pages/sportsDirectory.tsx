// Sports → Leagues (round 26): every league as a themed tile, grouped by sport; your followed teams' leagues come first.
// A tile opens that league's own page (pages/leaguePage.tsx); Olympics has its own (pages/olympics.tsx).
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { LEAGUES, leagueTheme, type League, type SportGroup } from '../../../shared/sports';
import '../styles/league.css';

const ORDER: SportGroup[] = ['Football', 'Basketball', 'Baseball', 'Hockey', 'Soccer', 'College', 'Racing', 'Combat', 'Golf & Tennis'];

export function LeagueDirectory() {
  const { settings } = useApp();
  const nav = useNavigate();
  const favLeagues = useMemo(() => new Set((settings.favoriteTeams ?? []).map((k) => k.split(':')[0])), [settings.favoriteTeams]);
  const mine = LEAGUES.filter((l) => favLeagues.has(l.id));
  let n = 0;
  const tile = (l: League | { id: string; short: string; name: string }, path: string, pre = '') => {
    const t = leagueTheme(l.id);
    return (
      <Focusable key={pre + l.id} as="div" focusKey={`LD-${n++}`} className="ld-tile" style={{ ['--la' as string]: t.a, ['--lb' as string]: t.b }} onEnter={() => nav(path)} testId={`${pre || 'league-'}${l.id}`} label={l.name}>
        <b className="ld-short">{l.short}</b>
        <span className="ld-name">{l.name}</span>
        {favLeagues.has(l.id) && <i className="ld-fav">Following</i>}
      </Focusable>
    );
  };
  return (
    <div className="ld" data-testid="sports-leagues">
      {mine.length > 0 && (
        <FocusSection focusKey="LD-mine" className="ld-group" row>
          <h2 className="lg-h">Your teams’ leagues</h2>
          <div className="ld-grid">{mine.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`, 'mine-'))}</div>
        </FocusSection>
      )}
      {ORDER.map((g) => {
        const list = LEAGUES.filter((l) => l.group === g);
        if (!list.length) return null;
        return (
          <FocusSection key={g} focusKey={`LD-${g}`} className="ld-group" row>
            <h2 className="lg-h">{g}</h2>
            <div className="ld-grid">{list.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`))}</div>
          </FocusSection>
        );
      })}
      <FocusSection focusKey="LD-games" className="ld-group" row>
        <h2 className="lg-h">The Games</h2>
        <div className="ld-grid">{tile({ id: 'olympics', short: 'Olympics', name: 'Summer & Winter Olympic Games' }, '/sports/olympics')}</div>
      </FocusSection>
    </div>
  );
}

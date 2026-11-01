// Sports → Leagues (round 26): every league as a themed tile, grouped by sport; your followed teams' leagues come first.
// A tile opens that league's own page (pages/leaguePage.tsx); Olympics has its own (pages/olympics.tsx).
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { SlideRow } from '../components/SlideRow';
import { LEAGUES, leagueTheme, type League, type SportGroup } from '../../../shared/sports';
import { leagueMark } from '../../../shared/sports-live';
import { aroundLeagues, liveByLeague, useAround } from './sportsLive';
import '../styles/league.css';
import '../styles/sports3.css';

const ORDER: SportGroup[] = ['Football', 'Basketball', 'Baseball', 'Hockey', 'Soccer', 'College', 'Racing', 'Combat', 'Golf & Tennis'];

export function LeagueDirectory() {
  const { settings } = useApp();
  const nav = useNavigate();
  const [only, setOnly] = useState<SportGroup | 'all'>('all');
  const favLeagues = useMemo(() => new Set((settings.favoriteTeams ?? []).map((k) => k.split(':')[0])), [settings.favoriteTeams]);
  const mine = LEAGUES.filter((l) => favLeagues.has(l.id));
  const around = useAround(useMemo(() => aroundLeagues(settings.favoriteTeams), [settings.favoriteTeams]));
  const live = useMemo(() => liveByLeague(around.data), [around.data]);
  const onNow = LEAGUES.filter((l) => live[l.id]);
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
      {only === 'all' && onNow.length > 0 && (
        <FocusSection focusKey="LD-live" className="ld-group" row>
          <h2 className="lg-h">Live now</h2>
          <SlideRow><div className="ld-grid">{onNow.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`, 'live-'))}</div></SlideRow>
        </FocusSection>
      )}
      {only === 'all' && mine.length > 0 && (
        <FocusSection focusKey="LD-mine" className="ld-group" row>
          <h2 className="lg-h">Your teams’ leagues</h2>
          <SlideRow><div className="ld-grid">{mine.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`, 'mine-'))}</div></SlideRow>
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

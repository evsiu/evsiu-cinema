// Sports → Leagues (round 26): every league as a themed tile, grouped by sport; your followed teams' leagues come first.
// A tile opens that league's own page (pages/leaguePage.tsx); Olympics has its own (pages/olympics.tsx).
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { LEAGUES, type League, type SportGroup } from '../../../shared/sports';
import { leagueMark } from '../../../shared/sports-live';
import { LeagueLogo } from '../components/sportsArt';
import type { AroundGame } from '../../../shared/sports-live';
import { liveByLeague } from './sportsLive';
import '../styles/league.css';
import '../styles/sports3.css';
import '../styles/sports4.css';
import '../styles/sports-b3.css';
import { usePageStateOf } from '../nav/restore';

/** the ledger's mark column is fixed-width: a long short name is abbreviated here (the row's label still carries the full name) */
const ledgerMark = (short: string) => ({ NASCAR: 'NAS', IndyCar: 'INDY', Olympics: 'OLY', Cricket: 'CRK' } as Record<string, string>)[short] ?? leagueMark(short).slice(0, 4); // nas-ok: NASCAR's short mark

const ORDER: SportGroup[] = ['Football', 'Basketball', 'Baseball', 'Hockey', 'Soccer', 'College', 'Racing', 'Combat', 'Golf & Tennis', 'Rugby'];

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
  // each league's next game today (a live one first); only the leagues the hub polls have one
  const next = useMemo(() => {
    const out: Record<string, { when: string; text: string }> = {};
    const sorted = [...(around ?? [])].filter((a) => a.game.state !== 'post' && a.game.sides).sort((x, y) => Number(y.game.state === 'in') - Number(x.game.state === 'in') || Date.parse(x.game.start) - Date.parse(y.game.start));
    for (const a of sorted) {
      if (out[a.league]) continue;
      const g = a.game;
      const d = new Date(g.start);
      const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      const same = d.toDateString() === new Date().toDateString();
      out[a.league] = { when: g.state === 'in' ? 'On now' : same ? `Today ${t}` : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${t}`, text: `${g.sides![0].short || g.sides![0].name} v ${g.sides![1].short || g.sides![1].name}` };
    }
    return out;
  }, [around]);
  let n = 0;
  // the ledger row: one column grid shared by every row (mark | name | live | next game), no coloured tiles
  const tile = (l: League | { id: string; short: string; name: string }, path: string, pre = '') => {
    const nx = next[l.id];
    return (
      <Focusable key={pre + l.id} as="div" focusKey={`LD-${n++}`} className={`ld-row${live[l.id] ? ' is-live' : ''}`} extraProps={{ 'data-mark': leagueMark(l.short) }} onEnter={() => nav(path)} testId={`${pre || 'league-'}${l.id}`} label={l.name}>
        <span className="ld-short ld-logo" aria-label={ledgerMark(l.short)}><LeagueLogo league={l.id} short={l.short} size={48} /></span>
        <span className="ld-name">{l.name}{favLeagues.has(l.id) && <i className="ld-fav">Following</i>}</span>
        <span className="ld-livecol">{live[l.id] ? <i className="ld-live"><i className="sg-dot" />{live[l.id]} LIVE</i> : null}</span>
        <span className="ld-next">{nx ? <><small>{nx.when}</small> <em>{nx.text}</em></> : <small className="ld-none">{l.id === 'olympics' ? 'Summer and Winter Games' : l.id === 'cricket' ? 'Results, once a day' : 'Open league'}</small>}</span>
      </Focusable>
    );
  };
  return (
    <div className="ld ld-ledger" data-testid="sports-leagues">
      <FocusSection focusKey="LD-chips" className="ld-chips" row testId="ld-chips">
        {(['all', ...ORDER] as const).map((g) => (
          <Focusable key={g} focusKey={`LD-chip-${g}`} className={`chip${only === g ? ' on' : ''}`} selected={only === g} onEnter={() => setOnly(g)} testId={`ld-chip-${g}`}>
            {g === 'all' ? 'All sports' : g}
            {g !== 'all' && LEAGUES.some((l) => l.group === g && live[l.id]) && <i className="ld-chip-dot" />}
          </Focusable>
        ))}
      </FocusSection>
      {only === 'all' && quick.length > 0 && (
        <FocusSection focusKey="LD-live" className="ld-group ld-quick">
          <h2 className="lg-h">Live &amp; yours <small>{onNow.length > 0 ? `${onNow.length} with a game on` : 'your teams’ leagues'}</small></h2>
          <div className="ld-list">{quick.map(([pre, l]) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`, pre))}</div>
        </FocusSection>
      )}
      {ORDER.filter((g) => only === 'all' || only === g).map((g) => {
        const list = LEAGUES.filter((l) => l.group === g);
        if (!list.length) return null;
        return (
          <FocusSection key={g} focusKey={`LD-${g}`} className="ld-group">
            <h2 className="lg-h">{g}</h2>
            <div className="ld-list">{list.map((l) => tile(l, `/sports/league/${encodeURIComponent(l.id)}`))}</div>
          </FocusSection>
        );
      })}
      {(only === 'all') && <FocusSection focusKey="LD-games" className="ld-group">
        <h2 className="lg-h">The Games and more</h2>
        <div className="ld-list">
          {tile({ id: 'olympics', short: 'Olympics', name: 'Summer & Winter Olympic Games' }, '/sports/olympics')}
          {tile({ id: 'cricket', short: 'Cricket', name: 'Cricket: recent matches' }, '/sports/cricket')}
        </div>
      </FocusSection>}
    </div>
  );
}

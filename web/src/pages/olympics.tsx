// The Olympics and Paralympics page (round 26, redesigned in round 44). ESPN's public feed has no Olympics endpoint, so there is no
// medal table or results feed here and none is invented. What is real: the Games calendar (shared/olympics.ts), what the guide airs
// (any programme or channel with "Olympic"/"Paralympic" in it, with a Watch button) and the sports on the programme. Out of season the
// page leads with a countdown to the next Games and what is on the programme; during the Games it leads with the day of the Games
// and today's coverage. Design notes: docs/sports-f1-olympics-design.md.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueTheme } from '../../../shared/sports';
import { dayOfGames, daysUntil, gamesOn, laterGames, nextGames, olyOnNow, openingLabel, type Games } from '../../../shared/olympics';
import { countdown } from '../../../shared/f1-ui';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import { useNow } from './useNow';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports4.css';
import '../styles/olympics.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import LiveDock from '../components/LiveDock';

const SUMMER = ['Athletics', 'Swimming', 'Gymnastics', 'Basketball', 'Football', 'Tennis', 'Cycling', 'Rowing', 'Boxing', 'Judo', 'Volleyball', 'Surfing', 'Skateboarding', 'Sailing', 'Fencing', 'Diving', 'Archery', 'Weightlifting', 'Rugby sevens', 'Flag football', 'Cricket', 'Lacrosse', 'Squash', 'Baseball & softball'];
const WINTER = ['Alpine skiing', 'Biathlon', 'Bobsled', 'Curling', 'Figure skating', 'Freestyle skiing', 'Ice hockey', 'Luge', 'Short track', 'Ski jumping', 'Snowboard', 'Speed skating'];
const OLY_SCOPE = { label: 'Olympics', words: ['olympic', 'olympics', 'paralympic', 'paralympics'] };

function Count({ g, now }: { g: Games; now: number }) {
  const c = countdown(g.opens, now);
  return (
    <div className="oly-count" data-testid="oly-clock" aria-label={`${c.d} days ${c.h} hours ${c.m} minutes until the opening ceremony`}>
      {([['days', c.d], ['hours', c.h], ['minutes', c.m]] as const).map(([l, v]) => (
        <div key={l}><strong>{String(v).padStart(l === 'days' ? 1 : 2, '0')}</strong><span>{l}</span></div>
      ))}
    </div>
  );
}

export function OlympicsPage() {
  const { source } = useApp();
  const nav = useNavigate();
  const now = useNow();
  const theme = leagueTheme('olympics');
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [], 'live:guide:olympics');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [], 'live:recordings');
  const on = useMemo(() => gamesOn(now), [now]);
  const next = nextGames(now);
  const later = useMemo(() => laterGames(now, 4), [now]);
  const [picked, setPicked] = useState<string | null>(null);
  const upcoming = useMemo(() => [next, ...later].filter((g): g is Games => !!g), [next, later]);
  const shown = on[0] ?? upcoming.find((g) => g.id === picked) ?? next;
  const [kind, setKind] = useState<'summer' | 'winter' | null>(null);
  const showKind = kind ?? shown?.kind ?? 'summer';
  const airing = useMemo(() => olyOnNow(guide.data, now), [guide.data, now]);
  const inGames = on.length > 0;
  useInitialFocus('OLY-back', []);
  return (
    <div className="page league-page olympics oly sx2" data-testid="olympics-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <LiveDock />
      <header className="lm-head oly-head">
        <span className="lm-mark" aria-hidden="true">Games</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" focusKey="OLY-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
            <Icon name="back" size={16} /> All sports
          </Focusable>
          <div className="lm-title">
            <small className="lg-kicker">The Games{theme.tagline ? ` · ${theme.tagline}` : ''}</small>
            <h1>Olympics &amp; Paralympics</h1>
          </div>
          <div className="lm-tools">
            {airing.length > 0 ? <span className="lg-pill live"><i className="sg-dot" /> {airing.length} on now</span> : <span className="lg-pill">{inGames ? 'Nothing airing right now' : 'No Games on right now'}</span>}
            {!inGames && next && <span className="lg-pill">{next.name} in {daysUntil(next, now)} days</span>}
          </div>
        </div>
      </header>
      <div className="lg-body oly-body">
        {shown && (
          <section className={`lg-block oly-hero${inGames ? ' on' : ''}`} data-testid="oly-countdown">
            <div className="oly-hero-main">
              <small className="s4-kick">{inGames ? 'On now' : shown === next ? 'Next Games' : 'Coming up'}</small>
              <h2>{shown.name}</h2>
              <p className="oly-city">{shown.city} · {openingLabel(shown)} to {openingLabel(shown, 'closes')}</p>
              {inGames ? (
                <p className="oly-day" data-testid="oly-day"><strong>Day {dayOfGames(shown, now).day}</strong> of {dayOfGames(shown, now).of}</p>
              ) : <Count g={shown} now={now} />}
            </div>
            {upcoming.length > 1 && !inGames && (
              <FocusSection focusKey="OLY-games" className="oly-list" row>
                <small className="s4-kick">The calendar</small>
                {upcoming.map((g) => (
                  <Focusable key={g.id} as="div" className={`oly-game${shown.id === g.id ? ' on' : ''}`} onEnter={() => setPicked(g.id)} onFocused={() => setPicked(g.id)} testId={`oly-game-${g.id}`} selected={shown.id === g.id} label={`${g.name}, opens ${openingLabel(g)}`}>
                    <b>{g.name}</b>
                    <small>{openingLabel(g)} · {g.kind === 'winter' ? 'Winter' : 'Summer'}{g.para ? ' · Paralympic' : ''}</small>
                  </Focusable>
                ))}
              </FocusSection>
            )}
          </section>
        )}
        {!shown && (
          <section className="lg-block" data-testid="oly-countdown"><h2 className="lg-h">The Games</h2><p className="muted">No upcoming Games are scheduled in our calendar. Coverage below shows anything the guide airs.</p></section>
        )}
        <section className="lg-block" data-testid="oly-live">
          <SportsTimeline channels={guide.data} rec={rec.data} scope={OLY_SCOPE} title={inGames ? 'Today’s coverage' : 'Olympic coverage'} reload={() => { guide.reload(); rec.reload(); }} idPrefix="OLY" />
        </section>
        <section className="lg-block" data-testid="oly-sports">
          <h2 className="lg-h">On the programme <small>{showKind === 'winter' ? `${WINTER.length} sports` : `${SUMMER.length} sports`}</small></h2>
          <FocusSection focusKey="OLY-kind" className="oly-seg" row>
            {(['summer', 'winter'] as const).map((k) => (
              <Focusable key={k} className={`chip${showKind === k ? ' on' : ''}`} onEnter={() => setKind(k)} testId={`oly-kind-${k}`} selected={showKind === k}>{k === 'summer' ? 'Summer sports' : 'Winter sports'}</Focusable>
            ))}
          </FocusSection>
          <div className="oly-tags" data-testid="oly-tags">{(showKind === 'winter' ? WINTER : SUMMER).map((s) => <span key={s}>{s}</span>)}</div>
        </section>
        <p className="muted lg-note">Live results and the medal table aren’t available: the sports data source we use has no Olympics feed. Streams and schedules come from your own channels and guide.</p>
      </div>
    </div>
  );
}
export default OlympicsPage;

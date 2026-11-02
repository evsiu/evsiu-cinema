// The Olympics page (round 26). ESPN's public feed has no Olympics endpoint, so there is no live medal table here; what is
// real is what the guide airs (any programme or channel with "Olympic" in it, with a Watch button) and the countdown to the
// next Games (Los Angeles 2028). Nothing is invented: when no Games are on, the page says so.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { Focusable, useInitialFocus } from '../nav/spatial';
import { leagueTheme } from '../../../shared/sports';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import '../styles/sports.css';
import '../styles/league.css';

const NEXT_GAMES = { name: 'Los Angeles 2028', opens: Date.UTC(2028, 6, 15, 3), closes: Date.UTC(2028, 6, 31, 3) };
const SUMMER = ['Athletics', 'Swimming', 'Gymnastics', 'Basketball', 'Football', 'Tennis', 'Cycling', 'Rowing', 'Boxing', 'Judo', 'Volleyball', 'Surfing', 'Skateboarding', 'Sailing', 'Fencing', 'Diving', 'Archery', 'Weightlifting', 'Rugby sevens', 'Flag football', 'Cricket', 'Lacrosse', 'Squash', 'Baseball & softball'];
const WINTER = ['Alpine skiing', 'Biathlon', 'Bobsled', 'Curling', 'Figure skating', 'Freestyle skiing', 'Ice hockey', 'Luge', 'Short track', 'Ski jumping', 'Snowboard', 'Speed skating'];
const OLY = /olympi|paralymp/i;
const OLY_SCOPE = { label: 'Olympics', words: ['olympic', 'olympics', 'paralympic', 'paralympics'] };

function useCountdown(to: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const ms = Math.max(0, to - now);
  const d = Math.floor(ms / 86_400_000);
  return { d, h: Math.floor(ms / 3_600_000) % 24, m: Math.floor(ms / 60_000) % 60, over: ms === 0 };
}

export function OlympicsPage() {
  const { source } = useApp();
  const nav = useNavigate();
  const theme = leagueTheme('olympics');
  const guide = useData(() => source.getLiveGuide({ hours: 36, sports: true }).catch(() => [] as LiveChannel[]), [], 'live:guide:olympics');
  const rec = useData(() => source.getRecordings().catch(() => ({ recordings: [], scheduled: [], series: [] }) as RecordingsData), [], 'live:recordings');
  const cd = useCountdown(NEXT_GAMES.opens);
  useInitialFocus('OLY-back', []);
  const live = useMemo(() => {
    const now = Date.now();
    return (guide.data ?? []).filter((c) => c.programs.some((p) => OLY.test(p.title) && Date.parse(p.start) <= now && Date.parse(p.end) > now) || (OLY.test(c.name)));
  }, [guide.data]);
  return (
    <div className="page league-page olympics" data-testid="olympics-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <header className="lg-hero">
        <span className="lg-mark" aria-hidden="true">Games</span>
        <Focusable className="chip sm lg-back" focusKey="OLY-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
          <Icon name="back" size={16} /> All sports
        </Focusable>
        <div className="lg-hero-body">
          <small className="lg-kicker">The Games</small>
          <h1>Olympics</h1>
          <p>{theme.tagline}</p>
          <div className="lg-chips">
            {live.length > 0 ? <span className="lg-pill live"><i className="sg-dot" /> {live.length} on now</span> : <span className="lg-pill">No Games on right now</span>}
            {!cd.over && <span className="lg-pill">{NEXT_GAMES.name} in {cd.d} days</span>}
          </div>
        </div>
      </header>
      <div className="lg-body">
        <section className="lg-block" data-testid="oly-countdown">
          <h2 className="lg-h">Next Games <small>{NEXT_GAMES.name}</small></h2>
          <div className="oly-count">
            {([['days', cd.d], ['hours', cd.h], ['minutes', cd.m]] as const).map(([l, v]) => (
              <div key={l}><strong>{String(v).padStart(l === 'days' ? 1 : 2, '0')}</strong><span>{l}</span></div>
            ))}
            <p>Opening ceremony {new Date(NEXT_GAMES.opens).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })}. Closing {new Date(NEXT_GAMES.closes).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' })}.</p>
          </div>
        </section>
        <section className="lg-block" data-testid="oly-live">
          <SportsTimeline channels={guide.data} rec={rec.data} scope={OLY_SCOPE} title="Olympic coverage" reload={() => { guide.reload(); rec.reload(); }} idPrefix="OLY" />
        </section>
        <section className="lg-block">
          <h2 className="lg-h">Summer sports</h2>
          <div className="oly-tags">{SUMMER.map((s) => <span key={s}>{s}</span>)}</div>
          <h2 className="lg-h">Winter sports</h2>
          <div className="oly-tags">{WINTER.map((s) => <span key={s}>{s}</span>)}</div>
        </section>
        <p className="muted lg-note">Live results and the medal table aren’t available: the sports data source we use has no Olympics feed. Streams and schedules come from your own channels and guide.</p>
      </div>
    </div>
  );
}

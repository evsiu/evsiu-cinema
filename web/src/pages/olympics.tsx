// The Olympics and Paralympics page (round 26, redesigned in round 44). ESPN's public feed has no Olympics endpoint, so there is no
// live medal table or results feed here and none is invented. What is real: the Games calendar (shared/olympics.ts), what the guide airs
// (any programme or channel with "Olympic"/"Paralympic" in it, with a Watch button), the sports on the programme and, since batch 17, the
// final medal tables of past Games and the LA 2028 competition schedule (/api/sports/open kinds olympics-medals and olympics-schedule, read from
// Wikipedia by the BFF; each has its own unavailable note, medal tables are hidden with hide-scores). Out of season the
// page leads with a countdown to the next Games and what is on the programme; during the Games it leads with the day of the Games
// and today's coverage. Design notes: docs/sports-f1-olympics-design.md.
import '../styles/sports-studio-events.css';
import '../styles/look-glass-sports.css';
import { useMemo, useState } from 'react';
import { Spinner } from '../components/ui';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { SportsTimeline } from '../components/SportsTimeline';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { leagueTheme } from '../../../shared/sports';
import { dayOfGames, daysUntil, gamesOn, laterGames, nextGames, olyOnNow, openingLabel, type Games } from '../../../shared/olympics';
import { countdown } from '../../../shared/f1-ui';
import type { LiveChannel, RecordingsData } from '../../../shared/types';
import type { MedalTable, OlympicsSchedule } from '../../../shared/sports-data';
import { useNow } from './useNow';
import '../styles/sports.css';
import '../styles/league.css';
import '../styles/sports4.css';
import '../styles/olympics.css';
import '../styles/sports-v2.css';
import '../styles/sports-fit.css';
import '../styles/sports-b5.css';
import '../styles/sports-b17.css';
import LiveDock from '../components/LiveDock';
import { fadeSwap } from '../nav/pageFade';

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

const dayName = (iso: string): { dow: string; num: string } => {
  const d = new Date(`${iso}T12:00:00Z`);
  return { dow: d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }), num: String(d.getUTCDate()) };
};

function Medals({ hide }: { hide: boolean }) {
  const { source } = useApp();
  const [id, setId] = useState<string | undefined>(undefined);
  const [all, setAll] = useState(false);
  const r = useData(() => source.sx('open', { league: 'olympics', kind: 'olympics-medals', id }).catch(() => undefined), [id], `oly:medals:${id ?? 'latest'}`);
  const ans = r.data as { available: boolean; stale?: boolean; credit?: string; data?: MedalTable } | undefined;
  const t = ans?.available ? ans.data : undefined;
  const rows = t ? (all ? t.rows : t.rows.slice(0, 10)) : [];
  return (
    <section className="lg-block" data-testid="oly-medals">
      <h2 className="lg-h">Medal tables <small>{t ? `${t.games.label} · final` : 'past Games'}</small></h2>
      {t && (
        <FocusSection focusKey="OLY-medal-games" className="oly-seg oly-seg-wrap" row>
          {t.options.map((o) => (
            <Focusable key={o.id} className={`chip${t.games.id === o.id ? ' on' : ''}`} selected={t.games.id === o.id} onEnter={() => { setId(o.id); setAll(false); }} testId={`oly-medals-${o.id}`}>{o.label}</Focusable>
          ))}
        </FocusSection>
      )}
      {r.data === undefined && r.loading ? <Spinner /> : !t ? (
        <p className="muted" data-testid="oly-medals-unavailable">The medal tables are unavailable right now. Try again in a few minutes.</p>
      ) : hide ? (
        <p className="muted" data-testid="oly-medals-hidden">Medal tables are hidden (spoiler-free). Turn scores back on in Settings to see them.</p>
      ) : (
        <>
          <div className="oly-medal-table" data-testid="oly-medal-table" role="table" aria-label={`${t.games.label} medal table`}>
            <div className="oly-mrow oly-mhead" role="row"><span>#</span><span>Nation</span><span className="g" title="Gold">G</span><span className="s" title="Silver">S</span><span className="b" title="Bronze">B</span><span title="Total">Total</span></div>
            <FocusSection focusKey="OLY-medal-rows" className="oly-mbody">
              {rows.map((m, i) => (
                <Focusable key={m.code} as="div" focusKey={`OLY-m${i}`} className={`oly-mrow${m.unofficial ? ' un' : ''}`} testId={`oly-medal-${m.code}`} onEnter={() => undefined} label={`${m.rank ? `${m.rank}. ` : ''}${m.name}, ${m.gold} gold, ${m.silver} silver, ${m.bronze} bronze`}>
                  <span>{m.rank ?? '–'}</span><span className="nm"><b>{m.code}</b> {m.name}{m.unofficial ? ' (not in the IOC table)' : ''}</span><span className="g">{m.gold}</span><span className="s">{m.silver}</span><span className="b">{m.bronze}</span><span className="t">{m.total}</span>
                </Focusable>
              ))}
            </FocusSection>
          </div>
          <div className="oly-mfoot">
            {t.rows.length > 10 && <Focusable className="chip sm" onEnter={() => setAll(!all)} testId="oly-medals-more">{all ? 'Show top 10' : `Show all ${t.rows.length}`}</Focusable>}
            <small className="ck-credit" data-testid="oly-medals-credit">{t.totals.gold} gold · {t.totals.silver} silver · {t.totals.bronze} bronze across {t.totals.nocs} nations. {ans?.credit ?? 'Medal tables from Wikipedia (CC BY-SA 4.0)'}.{ans?.stale ? ' Showing the last good copy.' : ''}</small>
          </div>
        </>
      )}
    </section>
  );
}

function La28Schedule() {
  const { source } = useApp();
  const r = useData(() => source.sx('open', { league: 'olympics', kind: 'olympics-schedule' }).catch(() => undefined), [], 'oly:la28');
  const ans = r.data as { available: boolean; stale?: boolean; credit?: string; data?: OlympicsSchedule } | undefined;
  const s = ans?.available ? ans.data : undefined;
  const [pick, setPick] = useState<string | null>(null);
  const first = s?.days.find((d) => d.gold > 0)?.date;
  const shown = s?.days.find((d) => d.date === pick) ?? s?.days.find((d) => d.date === first) ?? s?.days[0];
  return (
    <section className="lg-block" data-testid="oly-schedule">
      <h2 className="lg-h">Los Angeles 2028 schedule <small>{s ? `${s.totalEvents} gold-medal events · ${s.sports.length} sports` : 'competition days'}</small></h2>
      {r.data === undefined && r.loading ? <Spinner /> : !s || !shown ? (
        <p className="muted" data-testid="oly-schedule-unavailable">The competition schedule is unavailable right now. Try again in a few minutes.</p>
      ) : (
        <>
          <FocusSection focusKey="OLY-days" className="oly-days" row>
            {s.days.map((d) => {
              const n = dayName(d.date);
              return (
                <Focusable key={d.date} className={`oly-day-chip${shown.date === d.date ? ' on' : ''}`} selected={shown.date === d.date} onEnter={() => setPick(d.date)} onFocused={() => setPick(d.date)} testId={`oly-sday-${d.date}`} label={`July ${n.num}, ${d.gold} gold medal events`}>
                  <small>{n.dow}</small><b>{n.num}</b><i>{d.gold > 0 ? `${d.gold}` : '·'}</i>
                </Focusable>
              );
            })}
          </FocusSection>
          <div className="oly-sday" data-testid="oly-sday">
            <h3 className="ck-sub">July {dayName(shown.date).num} · {shown.gold > 0 ? `${shown.gold} gold-medal events` : 'preliminary rounds, no finals'}</h3>
            <div className="oly-tags">{shown.sports.map((x) => <span key={x.name}>{x.name}{x.gold > 0 ? ` · ${x.gold}` : ''}</span>)}</div>
          </div>
          <small className="ck-credit" data-testid="oly-schedule-credit">Dates and times are Pacific (Los Angeles). Numbers are gold-medal events that day. {ans?.credit ?? 'Schedule from Wikipedia (CC BY-SA 4.0)'}. The organising committee may still move sessions.{ans?.stale ? ' Showing the last good copy.' : ''}</small>
        </>
      )}
    </section>
  );
}

export function OlympicsPage() {
  const { source, settings } = useApp();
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
    <div className={`page league-page lm olympics oly sx2${settings.sportsV2 ? ' lm-v2' : ''}`} data-testid="olympics-page" style={{ ['--la' as string]: theme.a, ['--lb' as string]: theme.b }}>
      <LiveDock />
      <header className="lm-head oly-head">
        <span className="lm-mark" aria-hidden="true">Games</span>
        <div className="lm-row">
          <Focusable className="chip sm lg-back" focusKey="OLY-back" onEnter={() => nav('/sports')} testId="league-back" label="All sports">
            <Icon name="back" size={16} /> All sports
          </Focusable>
          <div className="lm-title">
            <small className="lg-kicker">The Games{theme.tagline && !settings.sportsV2 ? ` · ${theme.tagline}` : ''}</small>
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
        <Medals hide={!!settings.spoilerFree} />
        <La28Schedule />
        <section className="lg-block" data-testid="oly-sports">
          <h2 className="lg-h">On the programme <small>{showKind === 'winter' ? `${WINTER.length} sports` : `${SUMMER.length} sports`}</small></h2>
          <FocusSection focusKey="OLY-kind" className="oly-seg" row>
            {(['summer', 'winter'] as const).map((k) => (
              <Focusable key={k} className={`chip${showKind === k ? ' on' : ''}`} onEnter={() => fadeSwap(() => setKind(k))} testId={`oly-kind-${k}`} selected={showKind === k}>{k === 'summer' ? 'Summer sports' : 'Winter sports'}</Focusable>
            ))}
          </FocusSection>
          <div className="oly-tags" data-testid="oly-tags">{(showKind === 'winter' ? WINTER : SUMMER).map((s) => <span key={s}>{s}</span>)}</div>
        </section>
        <p className="muted lg-note">There is no free live results feed for the Games themselves, so nothing here updates during a Games. Medal tables of past Games and the LA 2028 schedule are read from Wikipedia; streams come from your own channels and guide.</p>
      </div>
    </div>
  );
}
export default OlympicsPage;

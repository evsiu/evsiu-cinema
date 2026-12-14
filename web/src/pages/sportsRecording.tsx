// Sports v2 › Recording (14 Dec 2026): the household's recording rules on one small page. The teams whose every game is recorded (picked
// league by league, the leagues of the Sports page in its order), the leagues whose every playoff game is recorded, how long those
// recordings stay (7 days by default: a game goes stale fast), and what the rules have scheduled. The server applies them every 30 minutes
// (server/src/sports/autorec.ts; the rules: shared/sports-autorec.ts); recordings made by hand are never touched.
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, setFocus } from '../nav/spatial';
import { orderRows } from '../../../shared/league-order';
import { hasTable, leagueById, type SportSide } from '../../../shared/sports';
import { KEEP_DAYS, PLAYOFF_LEAGUES, TEAM_LEAGUES, type AutoRecRules, type AutoRecStatus, type AutoRecTeam } from '../../../shared/sports-autorec';
import { fmtDate } from '../../../shared/date-format';
import { Badge } from './sportsHub';
import { SkeletonRows } from './sportsLive';
import '../styles/sports-recording.css';

const KEEP_LABEL: Record<number, string> = { 3: '3 days', 7: '7 days', 14: '2 weeks', 30: '30 days', 0: 'Until deleted' };
const when = (iso: string) => fmtDate(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const short = (id: string) => leagueById(id)?.short ?? id;
const sideOf = (t: AutoRecTeam): SportSide => ({ name: t.name, short: t.short ?? t.name.slice(0, 3).toUpperCase(), ...(t.logo ? { logo: t.logo } : {}), ...(t.color ? { color: t.color } : {}), teamId: t.teamId });

export function SportsRecording() {
  const { source, settings, toast } = useApp();
  const nav = useNavigate();
  const loaded = useData<AutoRecStatus>(() => (source.getAutoRec ? source.getAutoRec() : Promise.reject(new Error('Recording rules aren’t available here'))), [], 'sports:autorec');
  const [fresh, setFresh] = useState<AutoRecStatus | undefined>();
  const [saving, setSaving] = useState(false);
  // saves go one at a time, always the latest rules: picks made while one is on its way are sent after it, and an answer to rules
  // that have changed since is not shown (fast picks were lost when an older answer landed after a newer pick)
  const want = useRef<AutoRecRules | null>(null);
  const flying = useRef(false);
  const st = fresh ?? loaded.data;
  // the leagues with teams to pick: the Sports page's own, in its order
  const leagues = useMemo(() => {
    const followed = new Set((settings.favoriteTeams ?? []).map((k) => k.split(':')[0]!));
    const hidden = new Set(settings.sportsLeaguesHidden ?? []);
    return orderRows(settings.sportsLeagueOrder, followed).filter((id) => !hidden.has(id) && TEAM_LEAGUES.includes(id) && hasTable(leagueById(id)!));
  }, [settings.favoriteTeams, settings.sportsLeaguesHidden, settings.sportsLeagueOrder]);
  const [lg, setLg] = useState<string | undefined>();
  const pickLeague = lg ?? st?.rules.teams[0]?.league ?? leagues[0];
  const teams = useData(() => (pickLeague ? source.getStandings(pickLeague) : Promise.resolve(undefined)), [pickLeague], `st:${pickLeague}`);
  const roster = useMemo(() => {
    const seen = new Map<string, AutoRecTeam>();
    for (const g of teams.data?.groups ?? []) for (const r of g.rows) if (r.teamId && !seen.has(r.teamId)) seen.set(r.teamId, { league: pickLeague!, teamId: r.teamId, name: r.team.name, short: r.team.short, ...(r.team.logo ? { logo: r.team.logo } : {}), ...(r.team.color ? { color: r.team.color } : {}) });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [teams.data, pickLeague]);

  if (loaded.error && !st) return <ErrorNote error={loaded.error} retry={loaded.reload} />;
  if (!st) return <div className="rx"><SkeletonRows n={5} /></div>;
  // (the rules as picked, ahead of the server's answer)
  const rules = want.current ?? st.rules;
  const confirmed = st;

  const save = (next: AutoRecRules) => {
    const send = source.setAutoRec?.bind(source);
    if (!send) return;
    // the page answers at once; the server's answer (with what it scheduled) replaces it
    want.current = next;
    setFresh((f) => ({ ...(f ?? confirmed), rules: next }));
    if (flying.current) return;
    flying.current = true;
    setSaving(true);
    void (async () => {
      let last = confirmed;
      try {
        while (want.current) {
          const sent = want.current;
          try {
            const res = await send(sent);
            last = res;
            if (want.current === sent) {
              want.current = null;
              setFresh(res);
            }
          } catch (e) {
            want.current = null;
            setFresh(last);
            toast(`Couldn’t save: ${(e as Error).message}`, 'err');
          }
        }
      } finally {
        flying.current = false;
        setSaving(false);
      }
    })();
  };
  const has = (t: Pick<AutoRecTeam, 'league' | 'teamId'>) => rules.teams.some((x) => x.league === t.league && x.teamId === t.teamId);
  const toggleTeam = (t: AutoRecTeam) =>
    void save({ ...rules, teams: has(t) ? rules.teams.filter((x) => !(x.league === t.league && x.teamId === t.teamId)) : [...rules.teams, t] });
  // a chip's × with the remote: the focus goes to the chip beside it, or to the team's league when it was the last (not into nothing)
  const stopTeam = (t: AutoRecTeam) => {
    const i = rules.teams.findIndex((x) => x.league === t.league && x.teamId === t.teamId);
    const next = rules.teams[i + 1] ?? rules.teams[i - 1];
    toggleTeam(t);
    requestAnimationFrame(() => setFocus(next ? `RX-mine-${next.league}-${next.teamId}` : leagues.includes(t.league) ? `RX-lg-${t.league}` : 'RX-leagues'));
  };
  const playoffLeagues = PLAYOFF_LEAGUES.filter((id) => leagues.includes(id) || rules.playoffs.includes(id));
  const togglePlayoffs = (id: string) =>
    void save({ ...rules, playoffs: rules.playoffs.includes(id) ? rules.playoffs.filter((x) => x !== id) : [...rules.playoffs, id] });

  return (
    <div className={`rx${saving ? ' saving' : ''}`} data-testid="sports-recording">
      {!st.available && <p className="rx-note" data-testid="rx-unavailable">{st.note}</p>}
      {st.available && st.note && <p className="rx-note">{st.note}</p>}
      <div className="rx-cols">
        <div className="rx-main">
          <section className="rx-sec" data-testid="rx-teams">
            <div className="rx-head">
              <h2>Teams</h2>
              <p>Every game they play, from your channels.</p>
            </div>
            {rules.teams.length > 0 ? (
              <FocusSection focusKey="RX-mine" className="rx-mine" row>
                {rules.teams.map((t) => (
                  <Focusable key={`${t.league}:${t.teamId}`} focusKey={`RX-mine-${t.league}-${t.teamId}`} className="chip rx-team" onEnter={() => stopTeam(t)} testId={`rx-mine-${t.league}-${t.teamId}`} label={`Stop recording ${t.name}`} title={`Stop recording ${t.name}`}>
                    <Badge s={sideOf(t)} size={24} league={t.league} />
                    <span>{t.name}</span>
                    <small>{short(t.league)}</small>
                    <Icon name="close" size={14} />
                  </Focusable>
                ))}
              </FocusSection>
            ) : (
              <p className="rx-empty">No teams yet. Pick a league, then a team.</p>
            )}
            {leagues.length > 1 && (
              <FocusSection focusKey="RX-leagues" className="rx-leagues rx-lgpick" row>
                {leagues.map((id) => (
                  <Focusable key={id} focusKey={`RX-lg-${id}`} className={`chip sm${id === pickLeague ? ' on' : ''}`} selected={id === pickLeague} onEnter={() => setLg(id)} testId={`rx-league-${id}`}>{short(id)}</Focusable>
                ))}
              </FocusSection>
            )}
            {teams.loading && !teams.data ? <SkeletonRows n={3} /> : roster.length ? (
              <FocusSection focusKey={`RX-roster-${pickLeague}`} className="rx-roster">
                {roster.map((t) => (
                  <Focusable key={t.teamId} focusKey={`RX-t-${t.league}-${t.teamId}`} className={`rx-pick${has(t) ? ' on' : ''}`} selected={has(t)} onEnter={() => toggleTeam(t)} testId={`rx-team-${t.league}-${t.teamId}`} label={has(t) ? `Stop recording ${t.name}` : `Record every ${t.name} game`}>
                    <Badge s={sideOf(t)} size={30} league={t.league} />
                    <span className="rx-name">{t.name}</span>
                    <i className="rx-tick" aria-hidden="true">{has(t) && <Icon name="check" size={14} />}</i>
                  </Focusable>
                ))}
              </FocusSection>
            ) : (
              <p className="rx-empty">{teams.error ? 'This league’s teams couldn’t be loaded.' : 'No teams to pick in this league.'}</p>
            )}
          </section>

          {playoffLeagues.length > 0 && (
            <section className="rx-sec" data-testid="rx-playoffs">
              <div className="rx-head">
                <h2>Playoffs</h2>
                <p>Every playoff game in the leagues you pick.</p>
              </div>
              <FocusSection focusKey="RX-playoffs" className="rx-leagues" row>
                {playoffLeagues.map((id) => (
                  <Focusable key={id} focusKey={`RX-po-${id}`} className={`chip sm${rules.playoffs.includes(id) ? ' on' : ''}`} selected={rules.playoffs.includes(id)} onEnter={() => togglePlayoffs(id)} testId={`rx-playoffs-${id}`}>
                    {rules.playoffs.includes(id) && <Icon name="check" size={14} />}{short(id)}
                  </Focusable>
                ))}
              </FocusSection>
            </section>
          )}

          <section className="rx-sec" data-testid="rx-keep">
            <div className="rx-head">
              <h2>Keep recordings</h2>
              <p>Recordings made here are deleted after this long. Ones you record yourself are never touched.</p>
            </div>
            <FocusSection focusKey="RX-keep" className="rx-leagues" row>
              {KEEP_DAYS.map((d) => (
                <Focusable key={d} focusKey={`RX-keep-${d}`} className={`chip sm${rules.keepDays === d ? ' on' : ''}`} selected={rules.keepDays === d} onEnter={() => void save({ ...rules, keepDays: d })} testId={`rx-keep-${d}`}>{KEEP_LABEL[d]}</Focusable>
              ))}
            </FocusSection>
          </section>
        </div>

        <section className="rx-sec rx-side" data-testid="rx-upcoming">
          <div className="rx-head">
            <h2>Coming up</h2>
            <FocusSection focusKey="RX-links" className="rx-links" row>
              <Focusable focusKey="RX-all" className="chip sm" onEnter={() => nav('/live/recordings')} testId="rx-all-recordings">All recordings<Icon name="chevronRight" size={14} /></Focusable>
            </FocusSection>
          </div>
          {st.upcoming.length ? (
            <ol className="rx-list">
              {st.upcoming.map((u) => (
                <li key={`${u.league}:${u.gameId}`} data-testid="rx-up">
                  <i className="rx-dot" aria-hidden="true" />
                  <span className="rx-when">{when(u.start)}</span>
                  <b>{u.title}</b>
                  <small>{u.channelName} · {u.why === 'playoffs' ? `${short(u.league)} playoffs` : short(u.league)}</small>
                </li>
              ))}
            </ol>
          ) : (
            <p className="rx-empty">{rules.teams.length || rules.playoffs.length ? 'Nothing scheduled yet. Games are scheduled once they’re in the TV guide, about two days ahead.' : 'Pick a team or a league’s playoffs, and their games show here.'}</p>
          )}
          {st.missing.length > 0 && (
            <>
              {/* (the games the rules want that no guide programme matches: a channel we lack, or a guide that doesn't list the game) */}
              <h3 className="rx-sub">Not in your TV guide</h3>
              <ol className="rx-list off">
                {st.missing.slice(0, 8).map((m) => (
                  <li key={`${m.league}:${m.gameId}`} data-testid="rx-missing">
                    <span className="rx-when">{when(m.start)}</span>
                    <b>{m.title}</b>
                    <small>{m.nets.length ? `Airs on ${m.nets.join(', ')}` : 'No broadcast listed yet'}</small>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

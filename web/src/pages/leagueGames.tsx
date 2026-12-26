// Sports v2 league page, Games tab (14 Dec 2026): a league's games as one list read top to bottom in the order they start, instead of a rail
// read left to right. What was played sits above (recorded ones marked), what is on now and what comes next below; the list opens on the
// first live game (else the next one) resting a little above the middle, so the games before it show above as a hint. The day runs down
// the left edge, written sideways, and alternate days carry a faint band.
// Feel: the list scrolls in its own box under the league's header. With the remote each press glides the next row onto the resting line
// (the focus engine's eased scroll, `data-scroll-line`) and the row settles into place with a small spring from the side it came from; with a
// mouse or a finger the list snaps to rows. Transform and opacity only, nothing listens to scrolling.
// Data: the scoreboards of the window of days (shared/sports-games.ts gamesWindow; today's comes from the page, which keeps it live) and the
// DVR, whose recordings and timers are matched to the games, and the page's guide (where each game airs on our channels).
// A press (OK, a click, a tap) opens a row a little: the ways to watch it (each of our channels carrying it, live), record it or stop / cancel
// that, the recording or the full replay of a finished game, its score when scores are hidden, and its game page (shared gameActions).
// One row is open at a time; Back, a second press, or moving to another row with the remote closes it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { ErrorNote } from '../components/ui';
import { Icon } from '../components/Icon';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { buildGameList, gameActions, gamesWindow, localDay, type GameAction, type GameRow } from '../../../shared/sports-games';
import type { League, SportGame } from '../../../shared/sports';
import type { LiveChannel } from '../../../shared/types';
import { WatchReplay } from './WatchReplay';
import { airsOn } from '../../../shared/networks';
import { fmtDate } from '../../../shared/date-format';
import { addDays, Badge, ymd } from './sportsHub';
import { SkeletonRows } from './sportsLive';
import { useNow } from './useNow';
import '../styles/league-games.css';

/** where the focused row rests: this fraction of the list's height from its top */
export const GAMES_LINE = 0.4;
export const gameKey = (id: string) => `LGG-${id}`;

const time = (iso: string) => fmtDate(iso, { hour: 'numeric', minute: '2-digit' });
const score = (g: SportGame) => (g.sides && g.sides[0].score != null && g.sides[1].score != null ? `${g.sides[0].score}–${g.sides[1].score}` : '');

function Row({ r, hide, now, open, onEnter, onFocused }: { r: GameRow; hide: boolean; now: number; open: boolean; onEnter: () => void; onFocused: () => void }) {
  const { g, rec } = r;
  const s = g.sides;
  const recorded = rec?.kind === 'rec' && rec.rec.status === 'completed';
  // (a timer that has started is a recording too, before the DVR lists the file)
  const recording = (rec?.kind === 'rec' && rec.rec.status === 'recording') || (rec?.kind === 'timer' && rec.timer.status === 'recording');
  const win = (i: 0 | 1) => !hide && g.state === 'post' && s?.[i].winner === true;
  const soon = g.state === 'pre' ? Math.round((Date.parse(g.start) - now) / 60_000) : Infinity;
  const label = `${s ? `${s[0].name} at ${s[1].name}` : g.name}, ${g.state === 'in' ? 'live now' : g.state === 'post' ? (recorded ? 'recorded' : 'final') : time(g.start)}`;
  return (
    <Focusable as="div" focusKey={gameKey(g.id)} className={`gl-row ${g.state}${recorded ? ' rec' : ''}${open ? ' open' : ''}`} onEnter={onEnter} onFocused={onFocused} testId={`lgg-${g.id}`} label={label} extraProps={{ 'aria-expanded': open ? 'true' : 'false', 'data-line-at': '' }}>
      <span className="gl-time">{g.state === 'in' ? <><i className="gl-live-dot" />Live</> : time(g.start)}</span>
      <span className="gl-match">
        {s ? (
          <>
            <span className={`gl-side${win(0) ? ' win' : ''}`}><Badge s={s[0]} size={26} /><b className="gl-full">{s[0].name}</b><b className="gl-short">{s[0].short}</b></span>
            <span className="gl-at">@</span>
            <span className={`gl-side${win(1) ? ' win' : ''}`}><Badge s={s[1]} size={26} /><b className="gl-full">{s[1].name}</b><b className="gl-short">{s[1].short}</b></span>
          </>
        ) : <span className="gl-side"><b className="gl-full gl-ev">{g.name}</b></span>}
      </span>
      <span className="gl-score">{g.state !== 'pre' && !hide ? score(g) : ''}</span>
      <span className="gl-state">
        {/* (a phone shows the tag's dot only: the row's label says it) */}
        {recorded ? <em className="gl-tag rec"><span>Recorded</span></em> : recording ? <em className="gl-tag rec live"><span>Recording</span></em> : rec?.kind === 'timer' ? <em className="gl-tag set"><span>Set to record</span></em> : null}
        <span className="gl-sub">
          {g.state === 'in' ? (hide ? airsOn(g) ?? 'Live' : [g.detail, airsOn(g)].filter(Boolean).join(' · ')) : g.state === 'post' ? (recorded ? (hide ? '' : g.detail) : hide ? 'Final' : g.detail) : soon > 0 && soon < 120 ? `in ${soon < 60 ? `${soon} min` : '1 h'}${airsOn(g) ? ` · ${airsOn(g)}` : ''}` : airsOn(g) ?? ''}
        </span>
      </span>
    </Focusable>
  );
}

const actKey = (id: string, i: number) => `LGA-${id}-${i}`;
const actText = (a: GameAction): string =>
  a.kind === 'watch' ? a.label : a.kind === 'from-start' ? 'Watch from the start' : a.kind === 'play' ? 'Watch recording' : a.kind === 'record' ? 'Record'
    : a.kind === 'cancel' ? (a.stop ? 'Stop recording' : 'Cancel recording') : a.kind === 'reveal' ? 'Show score' : a.kind === 'details' ? a.label : 'Watch replay';
/** a phone's shorter wording, where the play icon already says "watch" ("ESPN", "Nets broadcast", "From the start"): two to a line */
const actBrief = (a: GameAction): string | undefined =>
  a.kind === 'watch' ? a.label.replace(/^Watch (on )?/, '').replace(/^./, (c) => c.toUpperCase()) : a.kind === 'from-start' ? 'From the start' : undefined;
const actIcon = (a: GameAction) =>
  a.kind === 'watch' || a.kind === 'play' ? <Icon name="play" size={16} /> : a.kind === 'from-start' ? <Icon name="restart" size={16} /> : a.kind === 'record' ? <i className="gl-rec-dot" />
    : a.kind === 'cancel' ? (a.stop ? <i className="gl-stop" /> : <Icon name="close" size={16} />) : a.kind === 'reveal' ? <Icon name="eye" size={16} /> : <Icon name="info" size={16} />;

/** the open row's controls: one line under the row (they wrap on a phone) and a note of where else it airs */
function Panel({ r, league, acts, note, onAct, onDown }: { r: GameRow; league: League; acts: GameAction[]; note?: string; onAct: (a: GameAction) => void; onDown: () => boolean }) {
  const { g } = r;
  return (
    <FocusSection focusKey={`LGA-${g.id}`} className="gl-panel" row testId={`lgg-panel-${g.id}`}>
      {acts.map((a, i) => a.kind === 'replay' ? (
        <WatchReplay key="replay" className="gl-act" req={{ league: league.id, id: g.id, start: g.start, name: g.name, ...(g.sides ? { sides: [g.sides[0].name, g.sides[1].name] as [string, string] } : {}) }} />
      ) : (
        <Focusable key={`${a.kind}-${i}`} focusKey={actKey(g.id, i)} className={`gl-act k-${a.kind}${i === 0 ? ' first' : ''}`} onEnter={() => onAct(a)} onArrow={(dir) => (dir === 'down' ? onDown() : true)} testId={`lgg-act-${a.kind}`} label={a.kind === 'watch' && a.sub ? `${a.label}, on ${a.sub}` : a.kind === 'record' && a.sub ? `Record ${a.sub}` : actText(a)}>
          {actIcon(a)}{actBrief(a) ? <><span className="gl-long">{actText(a)}</span><span className="gl-brief">{actBrief(a)}</span></> : <span>{actText(a)}</span>}{(a.kind === 'watch' || a.kind === 'record') && a.sub && <small>{a.sub}</small>}
        </Focusable>
      ))}
      {note && <span className="gl-note" data-testid="lgg-note">{note}</span>}
    </FocusSection>
  );
}

export function LeagueGames({ league, today, hide, open, onNow, guide }: {
  league: League;
  /** today's board (the page keeps it current while a game is live); undefined while it loads ([] if it failed) */
  today: SportGame[] | undefined;
  hide: boolean;
  /** what a game opens when it has no recording to play: its game / event page (`day`: the board it came from) */
  open: (g: SportGame, day?: string) => void;
  /** the focus key of the row the list opens on (Down from the tabs goes there, not to the game above it) */
  onNow?: (key: string | undefined) => void;
  /** the page's live guide (sports channels): which of our channels carries each game, and the airing Record schedules */
  guide?: LiveChannel[];
}) {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const now = useNow();
  const win = gamesWindow(league);
  // the other days of the window (today comes from the page)
  const days = useMemo(() => Array.from({ length: win.back + win.ahead + 1 }, (_, i) => i - win.back).filter((k) => k !== 0).map((k) => ymd(addDays(k))), [win.back, win.ahead]);
  const boards = useData(() => Promise.all(days.map((d) => source.getScoreboard(league.id, d).then((b) => b.games, () => undefined))), [league.id, profile?.id, days.join()], `lgg:${league.id}:${days[0]}`);
  const dvr = useData(() => source.getRecordings().catch(() => undefined), [], 'live:recordings:games');
  // the minute is enough for the day labels and "in 20 min"
  const minute = Math.floor(now / 60_000);
  const list = useMemo(() => buildGameList([...(boards.data ?? []), today], dvr.data, minute * 60_000, [...days, ymd(addDays(0))], guide), [boards.data, today, dvr.data, minute, days, guide]);
  const nowKey = list.nowId ? gameKey(list.nowId) : undefined;
  useEffect(() => onNow?.(nowKey), [nowKey, onNow]);

  // the list fills the screen below the header: its own scroller, so the header stays and the games before "now" show above it
  // (the element itself is the dependency: the list mounts after a skeleton, so its size and observers start when it appears)
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  box.current = el;
  const [h, setH] = useState(0);
  useLayoutEffect(() => {
    if (!el) return;
    const fit = () => {
      el.style.marginBottom = '';
      const r = el.getBoundingClientRect();
      const top = r.top + window.scrollY;
      // (on a phone the list ends above the tab bar floating at the bottom, not under it)
      const bar = document.querySelector('.phonebar');
      const bt = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().top : window.innerHeight;
      const under = bt < window.innerHeight ? window.innerHeight - bt + 8 : 0;
      const hh = Math.max(260, Math.round(window.innerHeight - under - top));
      // the page itself does not scroll (only the list): the padding the page keeps below its content is taken back with a negative margin
      const below = Math.max(0, document.documentElement.scrollHeight - (r.bottom + window.scrollY));
      const spare = window.innerHeight - (top + hh);
      if (below > spare) el.style.marginBottom = `${-(below - spare)}px`;
      setH(hh);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [el]);
  // open on "now": the row rests on the line, the games before it above (once per league; a refresh leaves the list where you put it)
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || !el || !h || !list.nowId) return;
    const row = el.querySelector<HTMLElement>(`[data-testid="lgg-${CSS.escape(list.nowId)}"]`);
    if (!row) return;
    el.scrollTop = Math.max(0, row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - el.clientHeight * GAMES_LINE);
    placed.current = true;
  }, [el, h, list.nowId]);
  // the hint above: shown while the first game is out of sight
  const first = useRef<HTMLDivElement>(null);
  const [atTop, setAtTop] = useState(false);
  useEffect(() => {
    const top = first.current;
    if (!el || !top || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setAtTop(!!e?.isIntersecting), { root: el, threshold: 0.5 });
    io.observe(top);
    return () => io.disconnect();
  }, [el]);
  // which way the last press went: the row that takes the focus settles in from that side (no re-render: a data attribute on the box)
  const lastIx = useRef(-1);
  const order = useMemo(() => new Map(list.days.flatMap((d) => d.rows).map((r, i) => [r.g.id, i])), [list]);
  // the open row (one at a time), and the games whose score was shown with scores hidden
  const [openId, setOpenId] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const wantFocus = useRef<string | undefined>(undefined);
  const kbd = () => document.documentElement.classList.contains('kbd');
  const focused = useCallback((id: string) => {
    // the remote moving on to another row closes the open one (a pointer passing over rows does not)
    if (kbd()) setOpenId((o) => (o && o !== id ? undefined : o));
    const i = order.get(id) ?? -1;
    if (box.current && lastIx.current >= 0 && i !== lastIx.current) box.current.dataset.dir = i > lastIx.current ? 'down' : 'up';
    lastIx.current = i;
  }, [order]);

  // a press opens the row (a second one closes it); with the remote the focus goes to its first control, so OK, OK does the obvious thing
  const toggle = (r: GameRow) => {
    setFree(true);
    if (openId === r.g.id) return setOpenId(undefined);
    setOpenId(r.g.id);
    wantFocus.current = kbd() ? r.g.id : undefined;
  };
  useEffect(() => {
    const id = wantFocus.current;
    if (!id || id !== openId || !el) return;
    wantFocus.current = undefined;
    // (the first control that drew: the replay chip draws once the server answers)
    const fk = el.querySelector(`[data-testid="lgg-panel-${CSS.escape(id)}"] [data-fk]`)?.getAttribute('data-fk');
    if (fk) setFocus(fk);
  }, [openId, el]);
  // Back closes the open row and puts the focus on it
  useBackHandler(() => {
    if (!openId) return false;
    const id = openId;
    setOpenId(undefined);
    if (kbd()) setFocus(gameKey(id));
    return true;
  }, !!openId);
  // the wheel / finger snap (CSS) is off from a press on a row until the wheel turns or a finger scrolls: a row opening or closing changes the height
  // above the row the list is snapped to, and the re-snap that follows would slide the pressed row away from the pointer (a second click
  // would land on a control)
  const [free, setFree] = useState(false);
  useEffect(() => {
    if (!free || !el) return;
    const back = () => setFree(false);
    el.addEventListener('wheel', back, { passive: true, once: true });
    el.addEventListener('touchmove', back, { passive: true, once: true });
    return () => {
      el.removeEventListener('wheel', back);
      el.removeEventListener('touchmove', back);
    };
  }, [free, el]);
  // a double-click in the list is one click: its second click lands where the first did, and by then a row near the bottom has moved up
  // to show its controls, so it would press one of them or open the next row (the browser counts a quick second click on the same spot:
  // event.detail 2)
  useEffect(() => {
    if (!el) return;
    const once = (e: MouseEvent) => {
      if (e.detail > 1) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    el.addEventListener('click', once, true);
    return () => el.removeEventListener('click', once, true);
  }, [el]);
  // an open row near the bottom: the list moves up just enough to show its controls (with the remote the row is on the line, well clear)
  useEffect(() => {
    if (!openId || !el) return;
    const t = requestAnimationFrame(() => {
      const p = el.querySelector(`[data-testid="lgg-panel-${CSS.escape(openId)}"]`);
      if (!p) return;
      const over = p.getBoundingClientRect().bottom - (el.getBoundingClientRect().bottom - 12);
      if (over > 0) el.scrollBy({ top: over, behavior: document.documentElement.dataset.fx === 'off' ? 'auto' : 'smooth' });
    });
    return () => cancelAnimationFrame(t);
  }, [openId, el]);

  // Down from the controls: the row closes first, then the next game takes the focus (so its glide onto the line is measured without the
  // controls above it, which would leave it a panel's height too high)
  const flat = useMemo(() => list.days.flatMap((d) => d.rows), [list]);
  const downFrom = (id: string): boolean => {
    const next = flat[(order.get(id) ?? -2) + 1];
    if (!next) return true;
    flushSync(() => setOpenId(undefined));
    setFocus(gameKey(next.g.id));
    return false;
  };

  const canRecord = !profile?.isKids;
  const nameOf = (g: SportGame) => (g.sides ? `${g.sides[0].short} @ ${g.sides[1].short}` : g.name);
  const act = (r: GameRow, a: GameAction) => {
    const { g } = r;
    if (a.kind === 'watch') nav(`/play/${encodeURIComponent(a.channelId)}?channel=1`);
    else if (a.kind === 'play' || a.kind === 'from-start') nav(`/play/${encodeURIComponent(a.recId)}?restart=1`);
    else if (a.kind === 'details') open(g, r.board);
    else if (a.kind === 'reveal') setShown((x) => new Set([...x, g.id]));
    else if (a.kind === 'record') {
      void source.record(a.programId).then(() => { toast(`Recording ${nameOf(g)}`); dvr.reload(); }, (e: Error) => toast(`Couldn’t schedule that — ${e.message || 'try again'}`, 'err'));
    } else if (a.kind === 'cancel') {
      void source.cancelRecording(a.timerId).then(() => { toast(a.stop ? `Stopped recording ${nameOf(g)}` : `Cancelled the recording of ${nameOf(g)}`); dvr.reload(); }, (e: Error) => toast(`Couldn’t do that — ${e.message || 'try again'}`, 'err'));
    }
  };

  if (boards.error && !boards.data && !today?.length) return <ErrorNote error={boards.error} retry={boards.reload} />;
  // (the list waits for today too: placed on "now" before today's games arrived, it opened on tomorrow's first game with today's then pushed in above)
  if ((!boards.data && boards.loading) || today === undefined) return <SkeletonRows n={8} />;
  if (!list.days.length) {
    const from = fmtDate(`${days[0]}T12:00:00`, { weekday: 'short', month: 'short', day: 'numeric' });
    const to = fmtDate(`${days[days.length - 1]}T12:00:00`, { weekday: 'short', month: 'short', day: 'numeric' });
    return <p className="empty lg-empty" data-testid="games-empty">No {league.short} {league.kind === 'field' ? 'events' : 'games'} between {from} and {to}.</p>;
  }
  const todayKey = localDay(now);
  const firstId = list.days[0]?.rows[0]?.g.id;
  return (
    <div className="gl-wrap">
      {list.earlier > 0 && (
        <p className={`gl-earlier${atTop ? ' gone' : ''}`} aria-hidden="true" data-testid="games-earlier">
          <span className="gl-up" />
          {list.earlier} earlier{list.earlierRecorded ? ` · ${list.earlierRecorded} recorded` : ''}
        </p>
      )}
      <FocusSection focusKey="LG-games" className="gl-section">
        <div ref={setEl} className={`gl${free ? ' free' : ''}`} data-scroll data-scroll-line={GAMES_LINE} style={{ height: h || undefined, ['--gl-h' as string]: `${h}px` }} data-testid="league-games">
          {list.days.map((d, i) => (
            <section key={d.key} className={`gl-day${i % 2 ? ' alt' : ''}${d.key === todayKey ? ' today' : d.offset < 0 ? ' past' : ''}`} data-day={d.key}>
              <div className="gl-gutter" aria-hidden="true"><span className="gl-dlabel">{d.label}</span></div>
              <div className="gl-rows">
                {d.rows.map((r) => (
                  <div key={r.g.id} className={`gl-slot${r.g.id === openId ? ' open' : ''}`} ref={r.g.id === firstId ? first : undefined} data-line>
                    {/* the line between what was played and what is on / next */}
                    {r.g.id === list.nowId && r.g.state !== 'post' && list.earlier > 0 && <div className="gl-now" aria-hidden="true"><span>Now</span></div>}
                    {/* the row and, open, its controls: one card (below the Now line, never over it) */}
                    <div className="gl-card">
                      <Row r={r} hide={hide && !shown.has(r.g.id)} now={now} open={r.g.id === openId} onEnter={() => toggle(r)} onFocused={() => focused(r.g.id)} />
                      {r.g.id === openId && (() => {
                        const { actions, note } = gameActions(r.g, { carriers: r.carriers ?? [], rec: r.rec, dvr: dvr.data, canRecord, hidden: hide && !shown.has(r.g.id), now, sport: league.sport });
                        return <Panel r={r} league={league} acts={actions} note={note} onAct={(a) => act(r, a)} onDown={() => downFrom(r.g.id)} />;
                      })()}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </FocusSection>
    </div>
  );
}

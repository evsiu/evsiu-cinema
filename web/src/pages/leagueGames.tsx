// Sports v2 league page, Games tab (14 Dec 2026): a league's games as one list read top to bottom in the order they start, instead of a rail
// read left to right. What was played sits above (recorded ones marked), what is on now and what comes next below; the list opens on the
// first live game (else the next one) resting a little above the middle, so the games before it show above as a hint. The day runs down
// the left edge, written sideways, and alternate days carry a faint band.
// Feel: the list scrolls in its own box under the league's header. With the remote each press glides the next row onto the resting line
// (the focus engine's eased scroll, `data-scroll-line`) and the row settles into place with a small spring from the side it came from; with a
// mouse or a finger the list snaps to rows. Transform and opacity only, nothing listens to scrolling.
// Data: the scoreboards of the window of days (shared/sports-games.ts gamesWindow; today's comes from the page, which keeps it live) and the
// DVR, whose recordings and timers are matched to the games.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp, useData } from '../app/context';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { buildGameList, gamesWindow, localDay, type GameRow } from '../../../shared/sports-games';
import type { League, SportGame } from '../../../shared/sports';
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

function Row({ r, hide, now, onEnter, onFocused }: { r: GameRow; hide: boolean; now: number; onEnter: () => void; onFocused: () => void }) {
  const { g, rec } = r;
  const s = g.sides;
  const recorded = rec?.kind === 'rec' && rec.rec.status === 'completed';
  const recording = rec?.kind === 'rec' && rec.rec.status === 'recording';
  const win = (i: 0 | 1) => !hide && g.state === 'post' && s?.[i].winner === true;
  const soon = g.state === 'pre' ? Math.round((Date.parse(g.start) - now) / 60_000) : Infinity;
  const label = `${s ? `${s[0].name} at ${s[1].name}` : g.name}, ${g.state === 'in' ? 'live now' : g.state === 'post' ? (recorded ? 'recorded' : 'final') : time(g.start)}`;
  return (
    <Focusable as="div" focusKey={gameKey(g.id)} className={`gl-row ${g.state}${recorded ? ' rec' : ''}`} onEnter={onEnter} onFocused={onFocused} testId={`lgg-${g.id}`} label={label}>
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
          {g.state === 'in' ? (hide ? g.broadcast ?? 'Live' : [g.detail, g.broadcast].filter(Boolean).join(' · ')) : g.state === 'post' ? (recorded ? (hide ? '' : g.detail) : hide ? 'Final' : g.detail) : soon > 0 && soon < 120 ? `in ${soon < 60 ? `${soon} min` : '1 h'}${g.broadcast ? ` · ${g.broadcast}` : ''}` : g.broadcast ?? ''}
        </span>
      </span>
    </Focusable>
  );
}

export function LeagueGames({ league, today, hide, open, onNow }: {
  league: League;
  /** today's board (the page keeps it current while a game is live); undefined while it loads ([] if it failed) */
  today: SportGame[] | undefined;
  hide: boolean;
  /** what a game opens when it has no recording to play: its game / event page (`day`: the board it came from) */
  open: (g: SportGame, day?: string) => void;
  /** the focus key of the row the list opens on (Down from the tabs goes there, not to the game above it) */
  onNow?: (key: string | undefined) => void;
}) {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const now = useNow();
  const win = gamesWindow(league);
  // the other days of the window (today comes from the page)
  const days = useMemo(() => Array.from({ length: win.back + win.ahead + 1 }, (_, i) => i - win.back).filter((k) => k !== 0).map((k) => ymd(addDays(k))), [win.back, win.ahead]);
  const boards = useData(() => Promise.all(days.map((d) => source.getScoreboard(league.id, d).then((b) => b.games, () => undefined))), [league.id, profile?.id, days.join()], `lgg:${league.id}:${days[0]}`);
  const dvr = useData(() => source.getRecordings().catch(() => undefined), [], 'live:recordings:games');
  // the minute is enough for the day labels and "in 20 min"
  const minute = Math.floor(now / 60_000);
  const list = useMemo(() => buildGameList([...(boards.data ?? []), today], dvr.data, minute * 60_000, [...days, ymd(addDays(0))]), [boards.data, today, dvr.data, minute, days]);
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
  const focused = useCallback((id: string) => {
    const i = order.get(id) ?? -1;
    if (box.current && lastIx.current >= 0 && i !== lastIx.current) box.current.dataset.dir = i > lastIx.current ? 'down' : 'up';
    lastIx.current = i;
  }, [order]);

  const play = (r: GameRow) => {
    if (r.rec?.kind === 'rec' && r.rec.rec.status === 'completed') nav(`/play/${encodeURIComponent(r.rec.rec.id)}?restart=1`);
    else open(r.g, r.board);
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
        <div ref={setEl} className="gl" data-scroll data-scroll-line={GAMES_LINE} style={{ height: h || undefined, ['--gl-h' as string]: `${h}px` }} data-testid="league-games">
          {list.days.map((d, i) => (
            <section key={d.key} className={`gl-day${i % 2 ? ' alt' : ''}${d.key === todayKey ? ' today' : d.offset < 0 ? ' past' : ''}`} data-day={d.key}>
              <div className="gl-gutter" aria-hidden="true"><span className="gl-dlabel">{d.label}</span></div>
              <div className="gl-rows">
                {d.rows.map((r) => (
                  <div key={r.g.id} className="gl-slot" ref={r.g.id === firstId ? first : undefined}>
                    {/* the line between what was played and what is on / next */}
                    {r.g.id === list.nowId && r.g.state !== 'post' && list.earlier > 0 && <div className="gl-now" aria-hidden="true"><span>Now</span></div>}
                    <Row r={r} hide={hide} now={now} onEnter={() => play(r)} onFocused={() => focused(r.g.id)} />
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

// Sports → Leagues (11 Dec 2026 rework, from a friend's test notes): one thick, left-aligned row per league, no cards. A row grows when you
// point at it or the D-pad lands on it; the profile can put the rows in its own order (Reorder: drag, or OK + Up / Down on a remote).
// The rows fade out toward the right, where one silent clip of the lit row's sport plays (pages/sportsReel.tsx); it changes as you move,
// after a short dwell and a cross-fade, so scrolling past ten leagues never flickers ten videos.
import { aheadOf } from '../data/pages';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { LEAGUES, leagueById, type League } from '../../../shared/sports';
import { Icon } from '../components/Icon';
import type { AroundGame } from '../../../shared/sports-live';
import { LeagueLogo } from '../components/sportsArt';
import { liveByLeague } from './sportsLive';
import { SportReel } from './sportsReel';
import { SportStill } from './sportsStill';
import { moveRow, orderRows } from '../../../shared/league-order';
import '../styles/sports-rows.css';
import { fmtDate } from '../../../shared/date-format';

/** the two rows that are not ESPN leagues: they open their own pages */
const EXTRA = [
  { id: 'olympics', short: 'Olympics', name: 'Summer & Winter Olympic Games', path: '/sports/olympics', note: 'Summer and Winter Games' },
  { id: 'cricket', short: 'Cricket', name: 'Cricket: recent matches', path: '/sports/cricket', note: 'Results, once a day' },
] as const;
type RowItem = { id: string; short: string; name: string; path: string; note?: string; reel?: string };

const rowOf = (l: League): RowItem => ({ id: l.id, short: l.short, name: l.name, path: `/sports/league/${encodeURIComponent(l.id)}`, reel: l.id });
const ALL: RowItem[] = [...LEAGUES.map(rowOf), ...EXTRA.map((e) => ({ ...e }))];

const clock = (iso: string) => fmtDate(iso, { hour: 'numeric', minute: '2-digit' });

/** Sports v2 writes a game away @ home ("BOS @ WAS"); one-on-one sports (tennis, fights) have no home side, so they keep "v" */
const atSep = (league: string) => (['tennis', 'mma'].includes(leagueById(league)?.sport ?? '') ? ' v ' : ' @ ');

/**
 * `editing` lives on the page: its Reorder (v1) / Edit (v2) switch sits with the page's other tools (pages/misc.tsx, pages/sportsV2.tsx).
 * `v2` (Sports v2): the line lists every live game ("BOS @ WAS · CHI @ SEA"), and Edit can also remove and add leagues (settings.sportsLeaguesHidden).
 */
export function LeagueRows({ around, hide, editing, setEditing, v2 = false }: { around: AroundGame[] | undefined; hide: boolean; editing: boolean; setEditing: (on: boolean) => void; v2?: boolean }) {
  const { settings, setSettings } = useApp();
  const nav = useNavigate();
  const followed = useMemo(() => new Set((settings.favoriteTeams ?? []).map((k) => k.split(':')[0]!)), [settings.favoriteTeams]);
  const saved = settings.sportsLeagueOrder;
  const [order, setOrder] = useState(() => orderRows(saved, followed));
  useEffect(() => setOrder(orderRows(saved, followed)), [saved, followed]);
  const [held, setHeld] = useState<string | null>(null);
  const [lit, setLit] = useState<string | null>(null);
  const live = useMemo(() => liveByLeague(around), [around]);
  const hidden = useMemo(() => new Set(v2 ? settings.sportsLeaguesHidden ?? [] : []), [v2, settings.sportsLeaguesHidden]);
  // v2: every game being played now, per league, away @ home, in start order
  const liveList = useMemo(() => {
    const out: Record<string, string> = {};
    if (!v2) return out;
    const games = (around ?? []).filter((a) => a.game.state === 'in' && a.game.sides).sort((x, y) => Date.parse(x.game.start) - Date.parse(y.game.start));
    for (const a of games) {
      const [aw, hm] = a.game.sides!;
      const vs = `${aw.short || aw.name}${atSep(a.league)}${hm.short || hm.name}`;
      out[a.league] = out[a.league] ? `${out[a.league]} · ${vs}` : vs;
    }
    return out;
  }, [v2, around]);
  // each league's next game today (a live one first)
  const next = useMemo(() => {
    const out: Record<string, string> = {};
    const sorted = [...(around ?? [])].filter((a) => a.game.state !== 'post' && a.game.sides).sort((x, y) => Number(y.game.state === 'in') - Number(x.game.state === 'in') || Date.parse(x.game.start) - Date.parse(y.game.start));
    for (const a of sorted) {
      if (out[a.league]) continue;
      const g = a.game;
      const vs = `${g.sides![0].short || g.sides![0].name}${v2 ? atSep(a.league) : ' v '}${g.sides![1].short || g.sides![1].name}`;
      out[a.league] = g.state === 'in' ? vs : `${clock(g.start)} · ${vs}`;
    }
    return out;
  }, [around]);
  const byId = useMemo(() => new Map(ALL.map((r) => [r.id, r])), []);
  // v2 leaves out the leagues the profile removed, except while editing (they show dimmed there, with Add)
  const rows = order.map((id) => byId.get(id)!).filter((r) => r && (editing || !hidden.has(r.id)));
  const toggleHidden = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSettings({ ...settings, sportsLeaguesHidden: next.size ? [...next] : undefined });
  };

  const save = useCallback((o: string[]) => setSettings({ ...settings, sportsLeagueOrder: o }), [settings, setSettings]);
  // every drop is kept at once (leaving the page mid-reorder keeps what was moved)
  useEffect(() => {
    if (editing && held === null && order.join() !== orderRows(saved, followed).join()) save(order);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held]);
  // leaving reorder (the page's Done) drops whatever is held and keeps the order
  useEffect(() => {
    if (editing) return;
    setHeld(null);
    if (order.join() !== orderRows(saved, followed).join()) save(order);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  // mouse / touch drag while reordering: the held row follows the pointer; it lands where it is let go
  const listRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pid: number } | null>(null);
  const onPointerDown = (id: string) => (e: React.PointerEvent) => {
    if (!editing || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag.current = { id, pid: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setHeld(id);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pid !== e.pointerId || !listRef.current) return;
    const els = [...listRef.current.querySelectorAll<HTMLElement>('[data-row]')];
    const at = els.findIndex((el) => { const r = el.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    const to = at < 0 ? els.length : at; // the slot before row `to`
    setOrder((o) => {
      const from = o.indexOf(d.id);
      const dest = to > from ? to - 1 : to;
      if (from < 0 || dest === from) return o;
      const out = o.slice();
      out.splice(from, 1);
      out.splice(dest, 0, d.id);
      return out;
    });
  };
  const dragEnd = useRef(0);
  const onPointerUp = (e: React.PointerEvent) => {
    if (drag.current?.pid !== e.pointerId) return;
    drag.current = null;
    dragEnd.current = performance.now();
    setHeld(null);
  };

  // with nothing pointed at or focused, the row nearest the middle of the screen lights the video (scrolling on a phone / with a wheel)
  const pointed = useRef<string | null>(null);
  useEffect(() => {
    let raf = 0;
    const pick = () => {
      raf = 0;
      if (pointed.current || !listRef.current) return;
      const mid = window.innerHeight / 2;
      let best: string | null = null;
      let bd = Infinity;
      for (const el of listRef.current.querySelectorAll<HTMLElement>('[data-row]')) {
        const r = el.getBoundingClientRect();
        const d = Math.abs(r.top + r.height / 2 - mid);
        if (d < bd) { bd = d; best = el.dataset.row ?? null; }
      }
      if (best) setLit(best);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(pick); };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    pick();
    return () => { window.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions); if (raf) cancelAnimationFrame(raf); };
  }, []);

  const litRow = lit ? byId.get(lit) : undefined;
  return (
    <div className={`lr${editing ? ' editing' : ''}`} data-testid="sports-leagues">
      {/* v2: a photo of the lit row's sport instead of a clip (pages/sportsStill.tsx) */}
      {v2 ? <SportStill row={litRow?.id} rows={rows.map((r) => r.id)} /> : <SportReel league={litRow?.reel} settled={hide} />}
      {editing && (
        <FocusSection focusKey="LR-head" className="lr-head" row>
          <span className="lr-hint" aria-live="polite">{held ? 'Move it up or down, then press again to drop it' : v2 ? 'Drag a league to move it (or press it, then Up and Down); remove or add one on its right' : 'Drag a league, or press it and move it with Up and Down'}</span>
          {saved?.length || hidden.size ? (
            <Focusable className="chip lr-reset" onEnter={() => { setHeld(null); setEditing(false); setSettings({ ...settings, sportsLeagueOrder: undefined, ...(v2 ? { sportsLeaguesHidden: undefined } : {}) }); }} testId="lr-reset" label={v2 ? 'Reset leagues' : 'Reset order'}>{v2 ? 'Reset' : 'Reset order'}</Focusable>
          ) : null}
        </FocusSection>
      )}
      <FocusSection focusKey="LR-list" className="lr-list" testId="lr-list">
        <div ref={listRef} className="lr-rows" onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
          {rows.map((r) => {
            const n = live[r.id] ?? 0;
            const nx = next[r.id];
            const line = (v2 && liveList[r.id]) || nx || r.note || r.name;
            const off = hidden.has(r.id);
            const row = (
              <Focusable
                key={r.id}
                as="div"
                focusKey={`LR-${r.id}`}
                to={editing ? undefined : r.path}
                className={`lr-row${n ? ' is-live' : ''}${held === r.id ? ' held' : ''}${lit === r.id ? ' lit' : ''}${off ? ' off' : ''}`}
                extraProps={{ 'data-row': r.id, onPointerDown: (e: React.PointerEvent) => { if (!editing) aheadOf(r.path, 0); onPointerDown(r.id)(e); }, onPointerEnter: () => { pointed.current = r.id; setLit(r.id); if (!editing) aheadOf(r.path, 180); } } as unknown as Record<string, string | undefined>}
                onPointerLeave={() => { pointed.current = null; }}
                onFocused={() => setLit(r.id)}
                onEnter={() => {
                  if (!editing) return nav(r.path);
                  if (performance.now() - dragEnd.current < 400) return; // the click that ends a drag
                  setHeld((h) => (h === r.id ? null : r.id));
                }}
                onArrow={(dir) => {
                  if (!editing || held !== r.id || (dir !== 'up' && dir !== 'down')) return true;
                  setOrder((o) => moveRow(o, r.id, dir === 'up' ? -1 : 1));
                  return false;
                }}
                testId={`league-${r.id}`}
                label={`${r.name}${n ? `, ${n} live` : ''}${followed.has(r.id) ? ', following' : ''}`}
              >
                <span className="lr-logo"><LeagueLogo league={r.id} short={r.short} size={64} /></span>
                <span className="lr-text">
                  <b className="lr-name">{r.short}</b>
                  <span className="lr-sub">
                    {n > 0 && <i className="lr-live"><i className="lr-dot" />{n} live</i>}
                    <span className="lr-next">{v2 ? line : nx ?? r.note ?? r.name}</span>
                    {followed.has(r.id) && <span className="lr-fav">Following</span>}
                  </span>
                </span>
                {editing && <span className="lr-grip" aria-hidden="true"><i /><i /><i /></span>}
              </Focusable>
            );
            if (!(v2 && editing)) return row;
            return (
              <div key={r.id} className={`lr-slot${off ? ' off' : ''}`}>
                {row}
                <Focusable className="chip icon lr-toggle" onEnter={() => toggleHidden(r.id)} testId={`lr-toggle-${r.id}`} label={`${off ? 'Add' : 'Remove'} ${r.short}`} title={off ? 'Add' : 'Remove'}>
                  <Icon name={off ? 'plus' : 'close'} size={18} />
                  <span className="sp-tool-label">{off ? 'Add' : 'Remove'}</span>
                </Focusable>
              </div>
            );
          })}
        </div>
      </FocusSection>
    </div>
  );
}
